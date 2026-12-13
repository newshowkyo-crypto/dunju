'use strict';

/**
 * L86 本地转码分档到真实播放器的闭环（独立工程部分）。
 *
 * 覆盖：受控 FFmpeg/FFprobe 装配与产物检查、真实多档生成、私有分档鉴权、
 * renditions 授权下发、换源重排后的档位替换与旧档留存、坏输入不伪造产物、
 * 撤下/封禁/会员门槛阻止新凭证。云接线（对象存储/CDN）留给 L49，本轮不触碰。
 *
 * 隔离环境：库 lumedrama_test_l86_local_transcode__<token>（守卫仅回环 + lumedrama*），
 * API 127.0.0.1:18160；合成账号与合成视频；本机 ffmpeg/ffprobe 缺失时真实转码
 * 用例跳过并记录原因，绝不伪造产物。
 */

const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');
const localTranscode = require('../services/local-transcode');

const API_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.L86_API_PORT || 18160);
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l86_local_transcode');
const ADMIN_KEY = 'l86-admin-key-0123456789';
const CLIENT_KEY = 'l86-client-key-0123456789';
const JWT_SECRET = 'l86-integration-secret-0123456789';
const MEDIA_CREDENTIAL_SECRET = 'l86-media-secret-0123456789';
const OPS_TOKEN = 'l86-ops-token-0123456789';
const ADMIN_PASSWORD = 'L0cal!Transcode86';
const FIXTURE_DIR = path.join(API_DIR, 'uploads', 'LumeDrama', 'test', 'l86');
const FIXTURE_REL = '/uploads/LumeDrama/test/l86/fixture.mp4';

const FFMPEG_BIN = localTranscode.resolveFfmpegBin(process.env);
const FFPROBE_BIN = localTranscode.resolveFfprobeBin(process.env);

let child = null;
let fixtureUrl = '';

async function adminLogin() {
  const res = await fetch(`${BASE}/api/admin/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: ADMIN_KEY },
    body: JSON.stringify({ email: 'l86boss@example.test', password: ADMIN_PASSWORD }),
  });
  const json = await res.json().catch(() => ({}));
  assert.equal(json.status, true, JSON.stringify(json));
  return json.token;
}

function adminHeaders(token) {
  return { 'Content-Type': 'application/json', key: ADMIN_KEY, Authorization: token };
}

async function clientHeaders(user) {
  const { signClientToken } = require(path.join(API_DIR, 'lib', 'session'));
  return { key: CLIENT_KEY, Authorization: `Bearer ${signClientToken(user, { ...process.env, JWT_SECRET }) }` };
}

before(async () => {
  await connectTestMongoose(MONGO_URI);
  await dropGuarded(mongoose.connection);

  const adminCol = mongoose.connection.db.collection('admins');
  await adminCol.deleteMany({ email: 'l86boss@example.test' });
  await adminCol.insertOne({
    name: 'L86 Boss',
    email: 'l86boss@example.test',
    password: bcrypt.hashSync(ADMIN_PASSWORD, 10),
    isActive: true,
    sessionVersion: 0,
  });

  // 合成视频 fixture：真实 ffmpeg 生成 640x360 / 4s H.264 mp4
  if (FFMPEG_BIN && FFPROBE_BIN) {
    fs.mkdirSync(FIXTURE_DIR, { recursive: true });
    const fixture = path.join(FIXTURE_DIR, 'fixture.mp4');
    await localTranscode.runCommand(
      FFMPEG_BIN,
      [
        '-hide_banner',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=640x360:rate=15:duration=4',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=4',
        '-c:v',
        'libx264',
        '-profile:v',
        'baseline',
        '-level',
        '3.0',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-shortest',
        fixture,
      ],
      { timeoutMs: 60_000 }
    );
    fixtureUrl = FIXTURE_REL;
  }

  child = spawn(process.execPath, ['server.js'], {
    cwd: API_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      MONGO_URI,
      NODE_ENV: 'test',
      CLIENT_KEY,
      ADMIN_KEY,
      JWT_SECRET,
      MEDIA_CREDENTIAL_SECRET,
      OPS_TOKEN,
      UPLOAD_MAX_FILE_SIZE: String(20 * 1024 * 1024),
      ...(FFMPEG_BIN ? { FFMPEG_BIN } : {}),
      ...(FFPROBE_BIN ? { FFPROBE_BIN } : {}),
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
  fs.rmSync(FIXTURE_DIR, { recursive: true, force: true });
});

// 用例之间清理台账与素材注册，避免跨用例污染
afterEach(async () => {
  const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));
  const ShortVideo = require(path.join(API_DIR, 'models', 'ShortVideo'));
  const MovieSeries = require(path.join(API_DIR, 'models', 'MovieSeries'));
  await TranscodeJob.deleteMany({});
  // ShortVideo 模型没有 name 字段，按测试统一写入的 fixture 地址精确清理
  if (fixtureUrl) await ShortVideo.deleteMany({ videoUrl: fixtureUrl });
  await MovieSeries.deleteMany({ name: /^L86 / });
});

const ffmpegAvailable = Boolean(FFMPEG_BIN && FFPROBE_BIN);

test('L86 本地通道环境状态与二进制探测', async () => {
  const worker = require(path.join(API_DIR, 'workers', 'transcode'));
  const okEnv = { FFMPEG_BIN: FFMPEG_BIN || '/bin/ffmpeg', FFPROBE_BIN: FFPROBE_BIN || '/bin/ffprobe' };
  const ok = worker.environmentStatus(okEnv);
  assert.equal(ok.driver, ffmpegAvailable ? 'local' : '');
  assert.equal(ok.configured, ffmpegAvailable);
  if (!ffmpegAvailable) {
    assert.ok(ok.blockedReason, '缺二进制时必须给出阻塞原因');
  }

  // 空路径会回退 PATH。显式指定缺失文件以稳定覆盖通道关闭状态。
  const broken = worker.environmentStatus({
    FFMPEG_BIN: path.join(FIXTURE_DIR, 'missing-ffmpeg'),
    FFPROBE_BIN: path.join(FIXTURE_DIR, 'missing-ffprobe'),
    OBJECT_STORAGE_DRIVER: '',
  });
  assert.equal(broken.configured, false);
  assert.ok(broken.blockedReason);
});

test('L86 受控装配：不存在输入直接失败且不产生产物目录外文件', async (t) => {
  if (!ffmpegAvailable) return t.skip('本机无可用 ffmpeg/ffprobe');
  await assert.rejects(
    () =>
      localTranscode.transcodeToRenditions({
        inputPath: path.join(FIXTURE_DIR, 'missing.mp4'),
        videoId: 'sv:missing',
        renditions: [{ name: '240p', height: 240, videoBitrateKbps: 400, audioBitrateKbps: 64 }],
        ffmpegBin: FFMPEG_BIN,
        ffprobeBin: FFPROBE_BIN,
      }),
    /转码输入不存在/
  );
});

test('L86 真实转码生成至少两档并通过 ffprobe 产物检查', async (t) => {
  if (!ffmpegAvailable) return t.skip('本机无可用 ffmpeg/ffprobe');
  const worker = require(path.join(API_DIR, 'workers', 'transcode'));
  const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));

  const enq = await worker.enqueueTranscode({
    videoId: 'media:/uploads/LumeDrama/test/l86/fixture.mp4',
    inputKey: FIXTURE_REL,
    sourceVersion: 'v1',
  });
  const result = await worker.runOnce();
  assert.equal(result.state, 'succeeded', JSON.stringify(result));
  assert.ok(Array.isArray(result.outputs) && result.outputs.length >= 2, '至少两档真实产物');

  const job = await TranscodeJob.findById(enq.job._id).lean();
  assert.equal(job.status, 'succeeded');
  for (const output of job.outputs) {
    const file = localTranscode.resolveTranscodedFile(job.videoId, path.basename(output.url));
    assert.ok(file && fs.existsSync(file), `档位文件必须存在: ${output.name}`);
    const probe = await localTranscode.probeFile(file, { ffprobeBin: FFPROBE_BIN });
    assert.equal(probe.height, output.height, '产物高度必须与档位一致');
    assert.ok(probe.duration > 0, '产物时长必须为正');
  }
});

test('L86 短剧分档入队、客户端授权与 Range 流读取', async (t) => {
  if (!ffmpegAvailable) return t.skip('本机无可用 ffmpeg/ffprobe');
  const worker = require(path.join(API_DIR, 'workers', 'transcode'));
  const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));
  const ShortVideo = require(path.join(API_DIR, 'models', 'ShortVideo'));
  const MovieSeries = require(path.join(API_DIR, 'models', 'MovieSeries'));
  const User = require(path.join(API_DIR, 'models', 'User'));

  const series = await MovieSeries.create({ name: 'L86 转码系列', description: '测试', isActive: true });
  const video = await ShortVideo.create({
    movieSeriesId: series._id,
    movieSeries: { _id: series._id, name: series.name },
    name: 'L86 第一集',
    episodeNumber: 1,
    coin: 0,
    duration: 4,
    isLocked: false,
    videoUrl: FIXTURE_REL,
  });
  const user = await User.create({
    name: 'L86 观众',
    email: `l86viewer_${Date.now()}@example.test`,
    password: 'Passw0rd!86',
  });

  const enq = await worker.enqueueTranscode({
    videoId: `sv:${video._id}`,
    inputKey: FIXTURE_REL,
    sourceVersion: FIXTURE_REL,
  });
  const run = await worker.runOnce();
  assert.equal(run.state, 'succeeded', JSON.stringify(run));
  const job = await TranscodeJob.findOne({ _id: enq.job._id }).lean();
  assert.ok(job.outputs.length >= 2, '短剧任务必须产出多档');

  // renditions 下发（授权用户）
  const headers = await clientHeaders(user);
  const rendRes = await fetch(
    `${BASE}/api/client/media/renditions?videoId=${video._id}`,
    { headers }
  );
  const rendJson = await rendRes.json();
  assert.equal(rendRes.status, 200, JSON.stringify(rendJson));
  assert.equal(rendJson.status, true);
  assert.ok(rendJson.data.renditions.length >= 2, '授权用户应看到全部真实档位');

  // 档位地址必须能反查回归属短剧（编码目录名与解码请求路径归一后匹配）
  const mediaStorage = require(path.join(API_DIR, 'services', 'media-storage'));
  const mapped = await mediaStorage.findVideoForTranscodedRel(
    { ShortVideo, TranscodeJob },
    rendJson.data.renditions[0].url.replace(/^\/uploads\//, '')
  );
  assert.ok(mapped && String(mapped._id) === String(video._id), '档位必须映射回原短剧');

  // 逐档换取凭证并 Range 读取
  for (const rendition of rendJson.data.renditions) {
    const tokenRes = await fetch(
      `${BASE}/api/client/media/token?path=${encodeURIComponent(rendition.url)}`,
      { headers }
    );
    const tokenJson = await tokenRes.json();
    assert.equal(tokenRes.status, 200, `${rendition.name}: ${JSON.stringify(tokenJson)}`);
    const streamUrl = /^https?:\/\//.test(tokenJson.data.url)
      ? tokenJson.data.url
      : `${BASE}${tokenJson.data.url}`;
    const streamRes = await fetch(streamUrl, { headers: { range: 'bytes=0-1023' } });
    assert.equal(streamRes.status, 206, `${rendition.name} 必须支持 Range 读取`);
    assert.ok(Number(streamRes.headers.get('content-length')) > 0);
  }

  // 未登录不得换凭证
  const anon = await fetch(`${BASE}/api/client/media/token?path=${encodeURIComponent(rendJson.data.renditions[0].url)}`, {
    headers: { key: CLIENT_KEY },
  });
  assert.equal(anon.status, 401);
});

test('L86 锁定集与撤下内容不得下发新凭证', async (t) => {
  const ShortVideo = require(path.join(API_DIR, 'models', 'ShortVideo'));
  const MovieSeries = require(path.join(API_DIR, 'models', 'MovieSeries'));
  const User = require(path.join(API_DIR, 'models', 'User'));
  const user = await User.create({
    name: 'L86 受限观众',
    email: `l86locked_${Date.now()}@example.test`,
    password: 'Passw0rd!86',
  });
  const headers = await clientHeaders(user);

  // 锁定集：未解锁 → 403
  const lockedSeries = await MovieSeries.create({ name: 'L86 付费系列', description: '', isActive: true, vipUnlock: false });
  const lockedVideo = await ShortVideo.create({
    movieSeriesId: lockedSeries._id,
    movieSeries: { _id: lockedSeries._id, name: lockedSeries.name },
    name: 'L86 付费集',
    episodeNumber: 9,
    coin: 10,
    duration: 4,
    isLocked: true,
    videoUrl: FIXTURE_REL,
  });
  await require(path.join(API_DIR, 'workers', 'transcode')).enqueueTranscode({
    videoId: `sv:${lockedVideo._id}`,
    inputKey: FIXTURE_REL,
    sourceVersion: FIXTURE_REL,
  });
  const lockedRes = await fetch(
    `${BASE}/api/client/media/token?path=${encodeURIComponent(FIXTURE_REL)}`,
    { headers }
  );
  assert.equal(lockedRes.status, 403, '锁定集不得签发凭证');

  // 撤下内容：任何人都不可再播
  await MovieSeries.findByIdAndUpdate(lockedSeries._id, { takedownStatus: 'takedown' });
  const takedownRes = await fetch(
    `${BASE}/api/client/media/token?path=${encodeURIComponent(FIXTURE_REL)}`,
    { headers }
  );
  assert.equal(takedownRes.status, 403, '撤下后必须拒绝');

  // 封禁账号：clientUserAuth 直接 403
  await User.findByIdAndUpdate(user._id, { isBlocked: true });
  const blockedRes = await fetch(`${BASE}/api/client/media/renditions?videoId=${lockedVideo._id}`, {
    headers,
  });
  assert.equal(blockedRes.status, 403, '封禁账号必须被拒');
});

test('L86 换源重排后档位替换且旧档保留在台账', async (t) => {
  if (!ffmpegAvailable) return t.skip('本机无可用 ffmpeg/ffprobe');
  const worker = require(path.join(API_DIR, 'workers', 'transcode'));
  const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));

  const first = await worker.enqueueTranscode({
    videoId: 'sv:rotate',
    inputKey: FIXTURE_REL,
    sourceVersion: 'v1',
  });
  const run1 = await worker.runOnce();
  assert.equal(run1.state, 'succeeded', JSON.stringify(run1));
  const oldOutputs = run1.outputs.map((o) => o.url);
  assert.ok(oldOutputs.length >= 2);

  const second = await worker.enqueueTranscode({
    videoId: 'sv:rotate',
    inputKey: FIXTURE_REL,
    sourceVersion: 'v2-changed',
  });
  assert.equal(second.duplicate, false);
  assert.equal(second.reason, 'source-changed');
  const run2 = await worker.runOnce();
  assert.equal(run2.state, 'succeeded', JSON.stringify(run2));

  const job = await TranscodeJob.findById(first.job._id).lean();
  assert.equal(job.sourceVersion, 'v2-changed');
  assert.ok(job.previousOutputs.length >= 2, '旧档位必须保留在 previousOutputs');
  assert.deepEqual(
    job.previousOutputs.map((o) => o.url).sort(),
    [...oldOutputs].sort()
  );
});

test('L86 坏输入不得伪造产物且按重试上限收敛', async (t) => {
  if (!ffmpegAvailable) return t.skip('本机无可用 ffmpeg/ffprobe');
  const worker = require(path.join(API_DIR, 'workers', 'transcode'));
  const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));

  const enq = await worker.enqueueTranscode({
    videoId: 'sv:broken-input',
    inputKey: '/uploads/LumeDrama/test/l86/missing-source.mp4',
    sourceVersion: 'v1',
  });
  const maxAttempts = Number(enq.job.maxAttempts) || 3;
  let last = null;
  for (let i = 0; i < maxAttempts; i += 1) {
    last = await worker.runOnce();
    assert.ok(['retrying', 'failed'].includes(last.state), JSON.stringify(last));
  }
  const job = await TranscodeJob.findById(enq.job._id).lean();
  assert.equal(job.status, 'failed');
  assert.equal(job.outputs.length, 0, '失败任务不得写入任何产物');
  assert.ok(job.lastError, '失败必须留下错误信息');
});
