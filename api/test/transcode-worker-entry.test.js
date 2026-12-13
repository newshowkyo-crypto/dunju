'use strict';

/**
 * L86 转码 worker 启停入口回归。
 *
 * 覆盖：单发 --once 正常退出并给可观测事件；常驻模式 SIGTERM 优雅退出；
 * 本地通道下经入口真实完成一条短剧分档任务。
 *
 * 隔离环境：库 lumedrama_test_l86_worker_entry（守卫仅回环 + lumedrama*），
 * 仅合成视频与合成台账；本机 ffmpeg/ffprobe 缺失时真实转码用例跳过并说明原因。
 */

const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const mongoose = require('mongoose');

const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');
const localTranscode = require('../services/local-transcode');
const worker = require('../workers/transcode');

const API_DIR = path.resolve(__dirname, '..');
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l86_worker_entry');
const FIXTURE_DIR = path.join(API_DIR, 'uploads', 'LumeDrama', 'test', 'l86entry');
const FIXTURE_REL = '/uploads/LumeDrama/test/l86entry/fixture.mp4';
const FFMPEG_BIN = localTranscode.resolveFfmpegBin(process.env);
const FFPROBE_BIN = localTranscode.resolveFfprobeBin(process.env);
const ffmpegAvailable = Boolean(FFMPEG_BIN && FFPROBE_BIN);

function runWorker(args, extraEnv = {}) {
  return spawn(process.execPath, [path.join(API_DIR, 'scripts', 'transcode-worker.js'), ...args], {
    cwd: API_DIR,
    env: {
      ...process.env,
      MONGO_URI,
      NODE_ENV: 'test',
      ...(FFMPEG_BIN ? { FFMPEG_BIN } : {}),
      ...(FFPROBE_BIN ? { FFPROBE_BIN } : {}),
      ...extraEnv,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function collect(stream) {
  let out = '';
  stream.on('data', (chunk) => {
    out += chunk.toString();
  });
  return { get: () => out };
}

// 只解析脚本自身输出的 JSON 行；数据库连接等第三方日志（如 [MongoDB]）直接忽略
function parseJsonLines(text) {
  return String(text)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line));
}

async function waitExit(child, timeoutMs = 20_000) {
  if (child.exitCode !== null) return child.exitCode;
  // 等 stdio 全部关闭，确保输出已 flush 后再断言日志内容
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  const closed = new Promise((resolve) => child.once('close', (code) => resolve(code)));
  const result = await Promise.race([closed, timeout]);
  clearTimeout(timer);
  return result;
}

before(async () => {
  await connectTestMongoose(MONGO_URI);
  await dropGuarded(mongoose.connection);
  if (ffmpegAvailable) {
    fs.mkdirSync(FIXTURE_DIR, { recursive: true });
    await localTranscode.runCommand(
      FFMPEG_BIN,
      [
        '-hide_banner', '-y',
        '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=15:duration=2',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
        '-c:v', 'libx264', '-profile:v', 'baseline', '-level', '3.0',
        '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
        path.join(FIXTURE_DIR, 'fixture.mp4'),
      ],
      { timeoutMs: 60_000 }
    );
  }
});

after(async () => {
  await mongoose.disconnect();
  fs.rmSync(FIXTURE_DIR, { recursive: true, force: true });
});

afterEach(async () => {
  const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));
  await TranscodeJob.deleteMany({});
});

test('L86 入口 --once 空队列正常退出且输出可观测事件', async () => {
  const child = runWorker(['--once']);
  const stdout = collect(child.stdout);
  const stderr = collect(child.stderr);
  const code = await waitExit(child);
  const out = stdout.get();
  assert.equal(code, 0, `stderr: ${stderr.get()}`);
  const events = parseJsonLines(out);
  assert.ok(events.some((e) => e.event === 'start' && e.mode === 'once'), '必须输出 start 事件');
  assert.ok(events.some((e) => e.event === 'run'), '必须执行至少一轮');
  assert.ok(events.some((e) => e.event === 'exit'), '必须输出 exit 事件');
  assert.ok(!events.some((e) => e.event === 'startup-failed' || e.event === 'fatal'), '不得出现启动失败');
});

test('L86 入口常驻模式按指令优雅退出', async () => {
  // Windows 上 SIGTERM 属无条件终止，监听器不执行；本机验证走 stdin stop 通道
  const child = runWorker(['--interval-ms', '60000']);
  const stdout = collect(child.stdout);
  const deadline = Date.now() + 15_000;
  for (;;) {
    if (stdout.get().includes('"event":"start"')) break;
    if (Date.now() > deadline) throw new Error(`worker 未在 15s 内启动: ${stdout.get()}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  child.stdin.write('stop\n');
  const code = await waitExit(child, 10_000);
  const events = parseJsonLines(stdout.get());
  assert.ok(events.some((e) => e.event === 'shutdown' && e.signal === 'stdin'), '必须响应 stdin stop 指令');
  assert.ok(events.some((e) => e.event === 'exit' && e.mode === 'daemon'), '必须完成优雅退出');
  assert.equal(code, 0, '优雅退出退出码应为 0');
});

test('L86 入口真实完成短剧分档任务', async (t) => {
  if (!ffmpegAvailable) return t.skip('本机无可用 ffmpeg/ffprobe');
  const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));
  const ShortVideo = require(path.join(API_DIR, 'models', 'ShortVideo'));
  const video = await ShortVideo.create({
    episodeNumber: 1,
    videoUrl: FIXTURE_REL,
    duration: 2,
    isLocked: false,
  });
  const enq = await worker.enqueueTranscode({
    videoId: `sv:${video._id}`,
    inputKey: FIXTURE_REL,
    sourceVersion: 'v1',
  });

  const child = runWorker(['--once']);
  const stdout = collect(child.stdout);
  const code = await waitExit(child, 60_000);
  assert.equal(code, 0, stdout.get());
  const job = await TranscodeJob.findById(enq.job._id).lean();
  assert.equal(job.status, 'succeeded', JSON.stringify(job));
  assert.ok(Array.isArray(job.outputs) && job.outputs.length >= 2, '应产出至少两档');
  await ShortVideo.deleteMany({ _id: video._id });
});
