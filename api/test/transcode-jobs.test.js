'use strict';

/**
 * L49 对象存储转码队列（独立工程部分）。
 *
 * 覆盖：任务入队幂等、FIFO 认领、成功落 outputs、失败重试上限、超限 failed；
 * 未配置对象存储/ffmpeg 时 runOnce 明确跳过并给出原因（fail-closed，不静默假装成功）；
 * ops 探针可查队列与阻塞原因。真实对象存储与 ffmpeg 属外部输入，本轮不伪造 real。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const mongoose = require('mongoose');

const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');

const API_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.L49_API_PORT || 18149);
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l49_transcode');
const OPS_TOKEN = 'l49-ops-token-0123456789';

let child = null;

before(async () => {
  await connectTestMongoose(MONGO_URI);
  await dropGuarded(mongoose.connection);
  child = spawn(process.execPath, ['server.js'], {
    cwd: API_DIR,
    env: {
      ...process.env,
      // 本用例验证阻塞信息，不受宿主机已安装的转码程序影响。
      FFMPEG_BIN: path.join(API_DIR, 'missing-ffmpeg'),
      FFPROBE_BIN: path.join(API_DIR, 'missing-ffprobe'),
      OBJECT_STORAGE_DRIVER: '',
      PORT: String(PORT),
      MONGO_URI,
      NODE_ENV: 'test',
      CLIENT_KEY: 'l49-client-key-0123456789',
      ADMIN_KEY: 'l49-admin-key-0123456789',
      JWT_SECRET: 'l49-integration-secret-0123456789',
      MEDIA_CREDENTIAL_SECRET: 'l49-media-secret-0123456789',
      OPS_TOKEN,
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
  await dropGuarded(mongoose.connection);
  await mongoose.disconnect();
});

async function opsFetch(route) {
  const res = await fetch(`${BASE}/api/ops${route}`, { headers: { 'x-ops-token': OPS_TOKEN } });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

test('L49 对象存储未配置时 fail-closed 且不虚构已配置', async () => {
  const { resolveObjectStorage, buildObjectKey, cdnCachePolicy } = require(
    path.join(API_DIR, 'services', 'object-storage')
  );
  delete process.env.OBJECT_STORAGE_DRIVER;
  const resolved = resolveObjectStorage();
  assert.equal(resolved.configured, false);
  assert.ok(resolved.reason, '必须给出未配置原因');

  assert.equal(buildObjectKey('videos', 'a b.mp4'), 'videos/a%20b.mp4');
  assert.equal(cdnCachePolicy('private'), 'private, max-age=0, must-revalidate');
  assert.equal(cdnCachePolicy('public'), 'public, max-age=31536000, immutable');
});

test('L49 转码任务状态机：入队幂等、FIFO、重试上限、成功记录 outputs', async () => {
  const worker = require(path.join(API_DIR, 'workers', 'transcode'));
  const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));

  const videoId = `vid_${Date.now()}_a`;
  const first = await worker.enqueueTranscode({ videoId, inputKey: 'in/a.mp4' });
  assert.equal(first.duplicate, false);
  const again = await worker.enqueueTranscode({ videoId, inputKey: 'in/a.mp4' });
  assert.equal(again.duplicate, true, '同一视频重复入队只能有一个任务');
  assert.equal(await TranscodeJob.countDocuments({ videoId }), 1);

  const job = await worker.claimNextJob();
  assert.equal(String(job.videoId), videoId);
  assert.equal(job.status, 'processing');

  const completed = await worker.completeJob(job, {
    outputs: [{ name: '480p', height: 480, url: 'https://cdn.example/v/480.m3u8' }],
    owner: job.leaseOwner,
  });
  assert.equal(completed.status, 'succeeded');
  assert.equal(completed.outputs.length, 1);

  // 第二个任务用于验证重试上限
  const videoB = `vid_${Date.now()}_b`;
  await worker.enqueueTranscode({ videoId: videoB, inputKey: 'in/b.mp4' });
  const jobB = await worker.claimNextJob();
  assert.equal(jobB.videoId, videoB);
  const retry = await worker.failJob(jobB, new Error('boom-1'), jobB.leaseOwner);
  assert.equal(retry.status, 'pending');
  assert.equal(retry.attempts, 1);
  const jobB2 = await worker.claimNextJob();
  assert.equal(jobB2.videoId, videoB);
  await worker.failJob(jobB2, new Error('boom-2'), jobB2.leaseOwner);
  const jobB3 = await worker.claimNextJob();
  assert.equal(jobB3.videoId, videoB);
  const dead = await worker.failJob(jobB3, new Error('boom-3'), jobB3.leaseOwner);
  assert.equal(dead.status, 'failed', '超过重试上限必须落入 failed');
  assert.equal(await worker.claimNextJob(), null, 'failed 任务不得再被认领');
});

test('L49 无存储/ffmpeg 时 runOnce 明确跳过并给出原因', async () => {
  const worker = require(path.join(API_DIR, 'workers', 'transcode'));
  const result = await worker.runOnce({ adapter: null, ffmpegBin: null });
  assert.equal(result.skipped, true);
  assert.ok(result.reason, '必须说明跳过原因');
});

test('L49 runOnce 注入依赖可完成转码并登记多码率产物', async () => {
  const worker = require(path.join(API_DIR, 'workers', 'transcode'));
  const videoId = `vid_${Date.now()}_c`;
  await worker.enqueueTranscode({ videoId, inputKey: 'in/c.mp4' });

  const fakeAdapter = { put: async ({ key }) => `https://cdn.example/${key}` };
  const result = await worker.runOnce({
    adapter: fakeAdapter,
    ffmpegBin: '/usr/bin/ffmpeg',
    transcodeFn: async ({ renditions }) =>
      renditions.map((rendition) => ({
        name: rendition.name,
        height: rendition.height,
        url: `https://cdn.example/${rendition.name}.m3u8`,
      })),
  });
  assert.equal(result.state, 'succeeded');
  assert.equal(result.outputs.length, worker.RENDITIONS.length);
  assert.equal(result.outputs[0].name, '240p');

  // 全部完成后队列为空
  assert.equal(await worker.claimNextJob(), null);
});

test('L49 ops 探针暴露队列与阻塞原因', async () => {
  const res = await opsFetch('/transcode');
  assert.equal(res.status, 200);
  assert.equal(res.body.status, true);
  assert.equal(res.body.data.configured, false);
  assert.ok(res.body.data.blockedReason);
  assert.equal(typeof res.body.data.pending, 'number');

  const unauthorized = await fetch(`${BASE}/api/ops/transcode`);
  assert.equal(unauthorized.status, 401);
});

test('L49 低带宽清晰度选择取可用最低档且不越界', async () => {
  const worker = require(path.join(API_DIR, 'workers', 'transcode'));
  const outputs = worker.RENDITIONS.map((r) => ({
    name: r.name,
    height: r.height,
    bitrateKbps: r.videoBitrateKbps,
  }));
  assert.equal(worker.pickRendition(outputs, 500).height, 240);
  assert.equal(worker.pickRendition(outputs, 1500).height, 480);
  assert.equal(worker.pickRendition(outputs, 10000).height, 720);
  assert.equal(worker.pickRendition([], 10000), null);
});
