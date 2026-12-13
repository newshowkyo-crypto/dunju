'use strict';

/**
 * L100 转码 worker 租约：迟到写回、续租、无租约存量回收与换源中断。
 *
 * 隔离环境：回环 MongoDB 隔离库，仅合成输入与合成转码产物；真实 FFmpeg/对象存储
 * 属外部输入（L49/L86），本轮只验证租约状态机与原子写回，不伪造真实媒体。
 */

const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const mongoose = require('mongoose');

const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');

const API_DIR = path.resolve(__dirname, '..');
const WORKER_PATH = path.join(API_DIR, 'workers', 'transcode');
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l100_worker_lease');
const LEASE_MS = 1000;

let worker;
let TranscodeJob;

const outputsFor = (tag, renditions) =>
  renditions.map((r) => ({ name: r.name, height: r.height, url: `https://cdn.example/v/${tag}/${r.name}.m3u8` }));

const syncOptions = (extra = {}) => ({
  adapter: { local: true, downloadTo: async () => {}, uploadFrom: async () => {} },
  ffmpegBin: '/usr/bin/ffmpeg',
  ffprobeBin: '/usr/bin/ffprobe',
  transcodeFn: async ({ renditions }) => outputsFor('auto', renditions),
  ...extra,
});

async function waitForProcessing(videoId, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const row = await TranscodeJob.findOne({ videoId, status: 'processing' }).lean();
    if (row) return row;
    if (Date.now() > deadline) throw new Error(`任务未进入 processing：${videoId}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  process.env.TRANSCODE_LEASE_MS = String(LEASE_MS);
  delete require.cache[require.resolve(WORKER_PATH)];
  worker = require(WORKER_PATH);
  TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));
  await connectTestMongoose(MONGO_URI);
  await dropGuarded(mongoose.connection);
  await TranscodeJob.syncIndexes();
});

after(async () => {
  if (mongoose.connection.readyState === 1) {
    await dropGuarded(mongoose.connection);
    await mongoose.disconnect();
  }
});

// 用例之间清理转码台账，避免残留 pending/processing 污染后续 FIFO 与回收计数
afterEach(async () => {
  await TranscodeJob.deleteMany({});
});

test('L100 runOnce：慢处理租约过期被重领后，旧成功写回不得发布或清除新租约', async () => {
  const videoId = `vid_${Date.now()}_late_ok`;
  await worker.enqueueTranscode({ videoId, inputKey: 'in/late.mp4', sourceVersion: 'v1' });

  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  // autoRenew=false：模拟续租未能运行的卡死/阻塞进程，租约自然过期后被重领
  const slow = syncOptions({
    autoRenew: false,
    transcodeFn: async ({ renditions }) => {
      await gate;
      return outputsFor('late', renditions);
    },
  });

  const aPromise = worker.runOnce(slow);
  const claimedByA = await waitForProcessing(videoId);

  // 等 A 的租约过期，由 B 回收并重领同一任务
  await sleep(LEASE_MS + 300);
  const recovered = await worker.recoverStaleJobs();
  assert.equal(recovered.recovered, 1, JSON.stringify(recovered));
  const b = await worker.claimNextJob();
  assert.equal(String(b._id), String(claimedByA._id));
  assert.notEqual(b.leaseOwner, claimedByA.leaseOwner);

  release();
  const aResult = await aPromise;
  assert.equal(aResult.state, 'lost-lease', JSON.stringify(aResult));

  const row = await TranscodeJob.findById(claimedByA._id).lean();
  assert.equal(row.status, 'processing', 'A 的迟到成功不得发布到已由 B 接手的任务');
  assert.equal(row.leaseOwner, b.leaseOwner, 'A 不得清除 B 的有效租约');
  assert.deepEqual(row.outputs ?? [], [], 'A 不得写入旧产物');

  // B 正常完成
  const done = await worker.completeJob(b, { outputs: outputsFor('b', worker.RENDITIONS), owner: b.leaseOwner });
  assert.equal(done.status, 'succeeded');
  assert.equal(done.leaseOwner, '');
});

test('L100 runOnce：旧 worker 的迟到失败不得把新持有者的任务打回 pending', async () => {
  const videoId = `vid_${Date.now()}_late_fail`;
  await worker.enqueueTranscode({ videoId, inputKey: 'in/latef.mp4', sourceVersion: 'v1' });

  let fail;
  const gate = new Promise((resolve) => {
    fail = resolve;
  });
  const slow = syncOptions({
    autoRenew: false,
    transcodeFn: async () => {
      await gate;
      throw new Error('A 侧装配失败');
    },
  });

  const aPromise = worker.runOnce(slow);
  const claimedByA = await waitForProcessing(videoId);

  await sleep(LEASE_MS + 300);
  await worker.recoverStaleJobs();
  const b = await worker.claimNextJob();
  assert.equal(String(b._id), String(claimedByA._id));

  fail(new Error('A 侧装配失败'));
  const aResult = await aPromise;
  assert.equal(aResult.state, 'lost-lease', JSON.stringify(aResult));

  const row = await TranscodeJob.findById(claimedByA._id).lean();
  assert.equal(row.status, 'processing', 'A 的迟到失败不得覆盖 B 的在途状态');
  assert.equal(row.leaseOwner, b.leaseOwner, 'A 不得清除 B 的租约');
});

test('L100 长任务靠续租完成，不被过期回收打断', async () => {
  const videoId = `vid_${Date.now()}_long`;
  await worker.enqueueTranscode({ videoId, inputKey: 'in/long.mp4', sourceVersion: 'v1' });

  const longRun = syncOptions({
    transcodeFn: async ({ renditions }) => {
      await sleep(LEASE_MS * 3);
      return outputsFor('long', renditions);
    },
  });

  const running = worker.runOnce(longRun);
  // 转码期间持续尝试回收；续租有效时一条都不应被回收
  let totalRecovered = 0;
  for (let i = 0; i < 8; i += 1) {
    await sleep(Math.floor((LEASE_MS * 3) / 8));
    const rec = await worker.recoverStaleJobs();
    totalRecovered += rec.recovered;
  }
  const result = await running;
  assert.equal(result.state, 'succeeded', JSON.stringify(result));
  assert.equal(totalRecovered, 0, '续租期间不得回收仍在正常处理的任务');

  const row = await TranscodeJob.findOne({ videoId }).lean();
  assert.equal(row.status, 'succeeded');
  assert.equal(row.leaseOwner, '');
  assert.ok(row.outputs.length > 0);
});

test('L100 无租约 processing 存量：探针可见并按明确规则回收', async () => {
  const legacy = await TranscodeJob.create({
    videoId: `vid_${Date.now()}_legacy`,
    inputKey: 'in/legacy.mp4',
    sourceVersion: 'l1',
    status: 'processing',
    attempts: 1,
    leaseOwner: '',
    leaseExpiresAt: null,
    startedAt: new Date(Date.now() - 3600_000),
    createdAt: new Date(Date.now() - 3600_000),
    updatedAt: new Date(Date.now() - 3600_000),
  });

  const status = await worker.transcodeStatus();
  assert.equal(status.staleProcessing, 1, '无租约且超宽限的 processing 必须计入待回收');

  const recovered = await worker.recoverStaleJobs();
  assert.equal(recovered.recovered, 1, JSON.stringify(recovered));

  const row = await TranscodeJob.findById(legacy._id).lean();
  assert.equal(row.status, 'pending');
  assert.equal(row.leaseOwner, '');
  assert.equal(row.leaseExpiresAt, null);
  assert.match(row.lastError, /lease-expired/);

  const after = await worker.transcodeStatus();
  assert.equal(after.staleProcessing, 0, '回收后探针必须归零');
});

test('L100 两 worker 并发回收互不重复', async () => {
  const videoId = `vid_${Date.now()}_race`;
  await worker.enqueueTranscode({ videoId, inputKey: 'in/race.mp4', sourceVersion: 'v1' });
  const job = await worker.claimNextJob();
  await TranscodeJob.updateOne(
    { _id: job._id },
    { $set: { leaseExpiresAt: new Date(Date.now() - 1000) } }
  );

  const [r1, r2] = await Promise.all([worker.recoverStaleJobs(), worker.recoverStaleJobs()]);
  assert.equal(r1.recovered + r2.recovered, 1, '同一任务只能被回收一次');
  const row = await TranscodeJob.findById(job._id).lean();
  assert.equal(row.status, 'pending');
});

test('L100 换源重排中断处理中任务：旧持有者迟到写回被拒', async () => {
  const videoId = `vid_${Date.now()}_resrc`;
  await worker.enqueueTranscode({ videoId, inputKey: 'in/r.mp4', sourceVersion: 'v1' });

  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const slow = syncOptions({
    transcodeFn: async ({ renditions }) => {
      await gate;
      return outputsFor('old', renditions);
    },
  });

  const aPromise = worker.runOnce(slow);
  const processing = await waitForProcessing(videoId);
  const oldOwner = processing.leaseOwner;

  // 处理中换源：任务被重排为 v2，旧持有者失去租约
  const requeued = await worker.enqueueTranscode({ videoId, inputKey: 'in/r.mp4', sourceVersion: 'v2' });
  assert.equal(requeued.reason, 'source-changed');
  assert.equal(requeued.job.status, 'pending');
  assert.equal(requeued.job.sourceVersion, 'v2');
  assert.equal(requeued.job.attempts, 0);
  assert.equal(requeued.job.leaseOwner, '');

  release();
  const aResult = await aPromise;
  assert.equal(aResult.state, 'lost-lease', JSON.stringify(aResult));

  const current = await TranscodeJob.findOne({ videoId }).lean();
  assert.equal(current.sourceVersion, 'v2');
  assert.equal(current.status, 'pending', 'A 不得用旧产物覆盖换源后的任务');
  assert.deepEqual(current.outputs ?? [], []);
  assert.notEqual(current.leaseOwner, oldOwner);

  // 新来源可被重新认领并完成
  const next = await worker.claimNextJob();
  assert.equal(next.sourceVersion, 'v2');
  const done = await worker.completeJob(next, { outputs: outputsFor('new', worker.RENDITIONS), owner: next.leaseOwner });
  assert.equal(done.status, 'succeeded');
  assert.equal(done.sourceVersion, 'v2');
});
