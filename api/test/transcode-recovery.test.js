'use strict';

/**
 * L85 转码队列可回收与媒体工作流接入（独立工程部分）。
 *
 * 隔离环境：库 lumedrama_test_l85_transcode_recovery（守卫仅回环 + lumedrama*），
 * API 127.0.0.1:18150，仅合成媒体字节；真实对象存储/ffmpeg 属外部输入（L49），
 * 本轮验证状态机、租约恢复、发布校验与入队接入，不伪造真实转码产物。
 */

const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const mongoose = require('mongoose');

const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');
const bcrypt = require('bcryptjs');

const API_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.L85_API_PORT || 18150);
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l85_transcode_recovery');
const OPS_TOKEN = 'l85-ops-token-0123456789';
const ADMIN_KEY = 'l85-admin-key-0123456789';
const JWT_SECRET = 'l85-integration-secret-0123456789';
const PASSWORD = 'Transc0de!85';

let child = null;

before(async () => {
  await connectTestMongoose(MONGO_URI);
  await dropGuarded(mongoose.connection);
  const adminCol = mongoose.connection.db.collection('admins');
  await adminCol.deleteMany({ email: 'l85boss@example.test' });
  await adminCol.insertOne({
    name: 'L85 Boss',
    email: 'l85boss@example.test',
    password: bcrypt.hashSync(PASSWORD, 10),
    isActive: true,
    sessionVersion: 0,
  });
  child = spawn(process.execPath, ['server.js'], {
    cwd: API_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      MONGO_URI,
      NODE_ENV: 'test',
      CLIENT_KEY: 'l85-client-key-0123456789',
      ADMIN_KEY,
      JWT_SECRET,
      MEDIA_CREDENTIAL_SECRET: 'l85-media-secret-0123456789',
      OPS_TOKEN,
      UPLOAD_MAX_FILE_SIZE: String(5 * 1024 * 1024),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', () => {});
  child.stderr.on('data', () => {});
  const deadline = Date.now() + 30000;
  for (;;) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) break;
    } catch { /* retry */ }
    if (Date.now() > deadline) throw new Error('API 未在 30s 内就绪');
    await new Promise((r) => setTimeout(r, 250));
  }
});

after(async () => {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await Promise.race([
      new Promise((r) => child.once('exit', r)),
      new Promise((r) => setTimeout(r, 5000)),
    ]);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  await mongoose.disconnect();
});

// 用例之间清理转码台账，避免残留 pending/processing 污染后续 FIFO 与回收计数
afterEach(async () => {
  const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));
  await TranscodeJob.deleteMany({});
});

const validOutput = (name = '240p', height = 240) => ({
  name,
  height,
  url: `https://cdn.example/v/${name}.m3u8`,
});

async function opsFetch(route, { token = OPS_TOKEN } = {}) {
  const headers = token ? { 'x-ops-token': token } : {};
  const res = await fetch(`${BASE}/api/ops${route}`, { headers });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

test('L85 源版本变更必须重排任务并保留旧输出', async () => {
  const worker = require(path.join(API_DIR, 'workers', 'transcode'));
  const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));

  const videoId = `vid_${Date.now()}_src`;
  const first = await worker.enqueueTranscode({
    videoId,
    inputKey: 'in/src.mp4',
    sourceVersion: 'v1',
  });
  assert.equal(first.duplicate, false);

  const job = await worker.claimNextJob();
  assert.equal(job.videoId, videoId);
  const done = await worker.completeJob(job, { outputs: [validOutput()], owner: job.leaseOwner });
  assert.equal(done.status, 'succeeded');

  const requeued = await worker.enqueueTranscode({
    videoId,
    inputKey: 'in/src.mp4',
    sourceVersion: 'v2',
  });
  assert.equal(requeued.duplicate, false, '来源版本变化必须产生新一轮任务');
  assert.equal(requeued.reason, 'source-changed');

  const row = await TranscodeJob.findOne({ videoId }).lean();
  assert.equal(row.sourceVersion, 'v2');
  assert.equal(row.status, 'pending');
  assert.equal(row.attempts, 0);
  assert.equal(row.leaseExpiresAt, null);
  assert.equal(row.outputs.length, 0, '重排后旧输出必须先转入保留区');
  assert.equal(row.previousOutputs.length, 1, '旧版本输出必须保留');
  assert.equal(row.previousOutputs[0].url, 'https://cdn.example/v/240p.m3u8');

  // 同一版本重复入队仍幂等
  const same = await worker.enqueueTranscode({
    videoId,
    inputKey: 'in/src.mp4',
    sourceVersion: 'v2',
  });
  assert.equal(same.duplicate, true);
});

test('L85 并发认领互斥：两个认领方不得拿到同一任务', async () => {
  const worker = require(path.join(API_DIR, 'workers', 'transcode'));
  const a = `vid_${Date.now()}_race_a`;
  const b = `vid_${Date.now()}_race_b`;
  await worker.enqueueTranscode({ videoId: a, inputKey: 'in/a.mp4', sourceVersion: 'a1' });
  await worker.enqueueTranscode({ videoId: b, inputKey: 'in/b.mp4', sourceVersion: 'b1' });

  const [j1, j2] = await Promise.all([worker.claimNextJob(), worker.claimNextJob()]);
  assert.ok(j1 && j2, '两个任务应分别被认领');
  assert.notEqual(j1.videoId, j2.videoId, '同一任务不得被重复认领');
  assert.ok(j1.leaseOwner && j1.leaseExpiresAt, '认领必须带租约');
  assert.ok(new Date(j1.leaseExpiresAt).getTime() > Date.now(), '租约必须向未来');
});

test('L85 崩溃后过期任务可回收并再次完成', async () => {
  const worker = require(path.join(API_DIR, 'workers', 'transcode'));
  const videoId = `vid_${Date.now()}_crash`;
  await worker.enqueueTranscode({ videoId, inputKey: 'in/crash.mp4', sourceVersion: 'c1' });
  const job = await worker.claimNextJob();
  assert.equal(job.videoId, videoId);

  // 模拟 worker 崩溃：租约过期后任务仍停在 processing
  const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));
  await TranscodeJob.updateOne(
    { _id: job._id },
    { $set: { leaseExpiresAt: new Date(Date.now() - 1000) } }
  );
  assert.equal(await worker.claimNextJob(), null, '租约过期的 processing 任务不得被直接认领');

  const recovered = await worker.recoverStaleJobs();
  assert.equal(recovered.recovered, 1, JSON.stringify(recovered));
  const again = await worker.claimNextJob();
  assert.equal(again.videoId, videoId, '回收后的任务必须可被重新认领');
  const done = await worker.completeJob(again, {
    outputs: [validOutput()],
    owner: again.leaseOwner,
  });
  assert.equal(done.status, 'succeeded');
});

test('L85 旧 worker 的迟到写回必须被拒绝', async () => {
  const worker = require(path.join(API_DIR, 'workers', 'transcode'));
  const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));

  const videoId = `vid_${Date.now()}_stale`;
  await worker.enqueueTranscode({ videoId, inputKey: 'in/stale.mp4', sourceVersion: 's1' });
  const old = await worker.claimNextJob();

  // 租约过期 → 回收 → 新 worker 认领
  await TranscodeJob.updateOne(
    { _id: old._id },
    { $set: { leaseExpiresAt: new Date(Date.now() - 1000) } }
  );
  await worker.recoverStaleJobs();
  const fresh = await worker.claimNextJob();
  assert.notEqual(fresh.leaseOwner, old.leaseOwner);

  const rejected = await worker.completeJob(old, {
    outputs: [validOutput('999p', 999)],
    owner: old.leaseOwner,
  });
  assert.equal(rejected, null, '旧 worker 的迟到写回必须被丢弃');
  const current = await TranscodeJob.findById(old._id).lean();
  assert.equal(current.status, 'processing');

  const done = await worker.completeJob(fresh, {
    outputs: [validOutput()],
    owner: fresh.leaseOwner,
  });
  assert.equal(done.status, 'succeeded');
});

test('L85 空或未验证输出不得标记成功', async () => {
  const worker = require(path.join(API_DIR, 'workers', 'transcode'));
  const videoId = `vid_${Date.now()}_badout`;
  await worker.enqueueTranscode({ videoId, inputKey: 'in/bad.mp4', sourceVersion: 'b1' });
  const job = await worker.claimNextJob();

  await assert.rejects(worker.completeJob(job, { outputs: [], owner: job.leaseOwner }), /outputs|输出/);
  await assert.rejects(
    worker.completeJob(job, { outputs: [{ name: '999p', height: 999, url: 'https://cdn.example/999.m3u8' }], owner: job.leaseOwner }),
    /档|rendition/
  );
  await assert.rejects(
    worker.completeJob(job, { outputs: [{ name: '240p', height: 240, url: 'not-a-url' }], owner: job.leaseOwner }),
    /url/i
  );
  await assert.rejects(
    worker.completeJob(job, { outputs: [{ name: '240p', height: 0, url: 'https://cdn.example/240.m3u8' }], owner: job.leaseOwner }),
    /height|高度/
  );

  // 任务仍可走失败重试路径，而不是假成功
  const failed = await worker.failJob(job, new Error('invalid outputs'), job.leaseOwner);
  assert.ok(failed.status === 'pending' || failed.status === 'failed');
});

test('L85 runOnce 先回收过期任务再认领并完成', async () => {
  const worker = require(path.join(API_DIR, 'workers', 'transcode'));
  const videoId = `vid_${Date.now()}_runonce`;
  await worker.enqueueTranscode({ videoId, inputKey: 'in/runonce.mp4', sourceVersion: 'r1' });

  // 造一条过期 processing
  const stuckId = `vid_${Date.now()}_runonce_stuck`;
  await worker.enqueueTranscode({ videoId: stuckId, inputKey: 'in/stuck.mp4', sourceVersion: 'r1' });
  const stuck = await worker.claimNextJob();
  const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));
  await TranscodeJob.updateOne(
    { _id: stuck._id },
    { $set: { leaseExpiresAt: new Date(Date.now() - 1000) } }
  );

  const options = {
    adapter: { put: async ({ key }) => `https://cdn.example/${key}` },
    ffmpegBin: '/usr/bin/ffmpeg',
    transcodeFn: async ({ renditions }) =>
      renditions.map((r) => ({ name: r.name, height: r.height, url: `https://cdn.example/${r.name}.m3u8` })),
  };
  // runOnce 每轮先回收再认领一个任务；跑到两条都完成为止
  for (let i = 0; i < 4; i += 1) {
    const outstanding = await TranscodeJob.countDocuments({
      videoId: { $in: [videoId, stuckId] },
      status: { $in: ['pending', 'processing'] },
    });
    if (outstanding === 0) break;
    const result = await worker.runOnce(options);
    assert.ok(['succeeded', 'retrying'].includes(result.state), JSON.stringify(result));
    assert.ok(result.jobId);
  }
  const rows = await TranscodeJob.find({ videoId: { $in: [videoId, stuckId] } }).lean();
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.status, 'succeeded', `${row.videoId} 必须被实际处理：${JSON.stringify(row)}`);
    assert.ok(row.outputs.length > 0, `${row.videoId} 完成时必须带产物`);
    assert.equal(row.leaseOwner, '', `${row.videoId} 完成后必须清除租约`);
  }
});

test('L85 ops 提供任务明细且未授权拒绝', async () => {
  const unauthorized = await opsFetch('/transcode/jobs', { token: null });
  assert.equal(unauthorized.status, 401);

  const authorized = await opsFetch('/transcode/jobs?limit=5');
  assert.equal(authorized.status, 200);
  assert.equal(authorized.body.status, true);
  assert.ok(Array.isArray(authorized.body.data.jobs), JSON.stringify(authorized.body.data));
  const status = await opsFetch('/transcode');
  assert.equal(typeof status.body.data.staleProcessing, 'number');
});

test('L85 上传视频文件自动入队且非视频文件不入队', async () => {
  const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));
  const adminHeaders = { key: ADMIN_KEY };
  const login = await fetch(`${BASE}/api/admin/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: ADMIN_KEY },
    body: JSON.stringify({ email: `l85boss@example.test`, password: PASSWORD }),
  });
  const loginJson = await login.json().catch(() => ({}));
  assert.equal(loginJson.status, true, JSON.stringify(loginJson));
  const headers = { key: ADMIN_KEY, Authorization: loginJson.token };

  const ftyp = Buffer.from([
    0x00, 0x00, 0x00, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d,
    0x00, 0x00, 0x02, 0x00, 0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x32,
  ]);
  const form = new FormData();
  form.append('folderStructure', 'LumeDrama/test/l85');
  form.append('content', new Blob([ftyp], { type: 'video/mp4' }), 'sample.mp4');
  const up = await fetch(`${BASE}/api/admin/file/upload-file`, {
    method: 'POST',
    headers,
    body: form,
  });
  const upJson = await up.json();
  assert.equal(up.status, 200, JSON.stringify(upJson));
  assert.equal(upJson.status, true);
  assert.ok(upJson.data?.transcode?.videoId, '视频上传响应必须带转码任务信息');
  const stored = await TranscodeJob.findOne({ videoId: upJson.data.transcode.videoId }).lean();
  assert.ok(stored, '视频上传必须实际入队');
  assert.equal(stored.status, 'pending');
  assert.ok(stored.sourceVersion, '入队必须携带来源版本');

  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  const form2 = new FormData();
  form2.append('folderStructure', 'LumeDrama/test/l85');
  form2.append('content', new Blob([pngSig], { type: 'image/png' }), 'cover.png');
  const up2 = await fetch(`${BASE}/api/admin/file/upload-file`, {
    method: 'POST',
    headers,
    body: form2,
  });
  const up2Json = await up2.json();
  assert.equal(up2Json.status, true);
  assert.equal(
    await TranscodeJob.countDocuments({ inputKey: { $regex: 'cover\\.png$' } }),
    0,
    '图片上传不得进入转码队列'
  );
});

test('L85 短剧新建与换源进入转码队列', async () => {
  const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));
  const login = await fetch(`${BASE}/api/admin/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: ADMIN_KEY },
    body: JSON.stringify({ email: 'l85boss@example.test', password: PASSWORD }),
  });
  const loginJson = await login.json().catch(() => ({}));
  assert.equal(loginJson.status, true, JSON.stringify(loginJson));
  const headers = { 'Content-Type': 'application/json', key: ADMIN_KEY, Authorization: loginJson.token };

  const seriesId = new mongoose.Types.ObjectId();
  await mongoose.connection.db.collection('movieseries').insertOne({
    _id: seriesId,
    name: 'L85 转码验收系列',
    description: 'L85 测试数据',
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  const createRes = await fetch(`${BASE}/api/admin/shortVideo/store`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      movieSeriesId: String(seriesId),
      name: `L85 ep ${Date.now()}`,
      videoUrl: 'https://cdn.example/l85-a.mp4',
    }),
  });
  const createJson = await createRes.json();
  assert.equal(createJson.status, true, JSON.stringify(createJson));
  const docId = createJson.data._id;

  let job = await TranscodeJob.findOne({ videoId: `sv:${docId}` }).lean();
  assert.ok(job, '短剧落库必须自动入队');
  assert.equal(job.sourceVersion, 'https://cdn.example/l85-a.mp4');

  const updateRes = await fetch(`${BASE}/api/admin/shortVideo/update/${docId}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ videoUrl: 'https://cdn.example/l85-b.mp4' }),
  });
  const updateJson = await updateRes.json();
  assert.equal(updateJson.status, true, JSON.stringify(updateJson));

  job = await TranscodeJob.findOne({ videoId: `sv:${docId}` }).lean();
  assert.equal(job.sourceVersion, 'https://cdn.example/l85-b.mp4', '换源后必须按新来源重排');
  assert.equal(job.attempts, 0, '重排必须重置尝试计数');
  assert.equal(job.outputs.length, 0, '重排后不得沿用旧产物');
});

test('L85 回收扫描索引已建立且重复同步幂等', async () => {
  const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));
  await TranscodeJob.syncIndexes();
  await TranscodeJob.syncIndexes();
  const keys = (await TranscodeJob.collection.indexes()).map((index) => index.key);
  assert.ok(
    keys.some((key) => key.status === 1 && key.leaseExpiresAt === 1),
    `缺少 {status,leaseExpiresAt} 索引：${JSON.stringify(keys)}`
  );
});

test('L85 存量无租约任务仍可被正常写回（旧数据兼容）', async () => {
  const worker = require(path.join(API_DIR, 'workers', 'transcode'));
  const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));

  const videoId = `vid_${Date.now()}_legacy`;
  await worker.enqueueTranscode({ videoId, inputKey: 'in/legacy.mp4', sourceVersion: 'l1' });
  const claimed = await worker.claimNextJob();
  // 模拟迁移前的存量任务：processing 但没有任何租约字段
  await TranscodeJob.updateOne(
    { _id: claimed._id },
    { $set: { leaseOwner: '', leaseExpiresAt: null } }
  );
  const legacy = await TranscodeJob.findById(claimed._id).lean();
  const done = await worker.completeJob(legacy, { outputs: [validOutput()] });
  assert.equal(done.status, 'succeeded', '无租约存量任务必须允许原持有者完成');
  assert.equal(done.leaseOwner, '');
});
