'use strict';

/**
 * L22 接通私有视频与拖动续播（回归）。
 *
 * 验收：新旧地址均执行权限要求；已授权媒体返回正确的 206/416，首帧与续播可用。
 *
 * 覆盖：
 *  - 直链 /uploads/<video>：免费样片可匿名 Range 读取；付费内容 403。
 *  - /api/client/media/token：未登录 401、无权 403、已解锁/VIP 发短时凭证。
 *  - /api/client/media/stream：Range 206（前缀/后缀）、非法范围 416、无 Range 200；
 *    篡改/过期凭证拒绝；凭证与请求路径 scope 不匹配拒绝。
 *
 * 隔离环境：库 lumedrama_l22_media，端口 18123；媒体文件落在 api/uploads/lume-l22/ 并在用例内清理。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const mongoose = require('mongoose');
const { resolveTestMongoUri, connectTestMongoose, createTestConnection, dropGuarded } = require('./helpers/test-db');

const API_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.L22_API_PORT || 18123);
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l22_media', 'L22_MONGO_URI');
const CLIENT_KEY = 'l22-client-key';
const JWT_SECRET = 'l22-jwt-secret';
const MEDIA_DIR = path.join(API_DIR, 'uploads', 'lume-l22');
const SAMPLE_REL = 'lume-l22/sample.mp4';
const PAID_REL = 'lume-l22/paid-ep3.mp4';

const User = require('../models/User');
const Setting = require('../models/Setting');
const MovieSeries = require('../models/MovieSeries');
const ShortVideo = require('../models/ShortVideo');
const UnlockHistory = require('../models/UnlockHistory');

let child = null;
let series;
let sampleVideo;
let paidVideo;

async function dropDatabase() {
  const conn = await createTestConnection(MONGO_URI);
  try {
    await dropGuarded(conn);
  } finally {
    await conn.close();
  }
}

async function waitForReady(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let last = 'no attempt';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return;
      last = `HTTP ${res.status}`;
    } catch (err) {
      last = err.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`API 未在 ${timeoutMs}ms 内就绪：${last}`);
}

function mediaBody(size, fillByte) {
  return Buffer.alloc(size, fillByte);
}

test.before(async () => {
  if (process.env.MEDIA_STREAM_SELF_BOOT !== '1') return;
  await dropDatabase();
  await connectTestMongoose(MONGO_URI);

  series = await MovieSeries.create({ name: 'L22 Private Series', description: 'x' });
  await Setting.create({
    siteName: 'Lume Drama',
    freeEpisodesForNonVip: 2,
    adRewardSwitch: false,
    adUnlockSwitch: false,
  });
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
  fs.writeFileSync(path.join(API_DIR, 'uploads', SAMPLE_REL), mediaBody(200 * 1024, 0x47));
  fs.writeFileSync(path.join(API_DIR, 'uploads', PAID_REL), mediaBody(120 * 1024, 0x50));

  sampleVideo = await ShortVideo.create({
    movieSeries: { _id: series._id, name: series.name },
    episodeNumber: 1,
    videoUrl: `/uploads/${SAMPLE_REL}`,
    isLocked: false,
    coin: 0,
  });
  paidVideo = await ShortVideo.create({
    movieSeries: { _id: series._id, name: series.name },
    episodeNumber: 3,
    videoUrl: `/uploads/${PAID_REL}`,
    isLocked: true,
    coin: 50,
  });

  child = spawn(process.execPath, ['server.js'], {
    cwd: API_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      MONGO_URI,
      CLIENT_KEY,
      ADMIN_KEY: 'l22-admin-key',
      JWT_SECRET,
      NODE_ENV: 'test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => process.stdout.write(`[api] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stderr.write(`[api:err] ${chunk}`));
  await waitForReady();
});

test.after(async () => {
  if (child && child.exitCode === null && !child.killed) {
    child.kill('SIGTERM');
    await Promise.race([
      new Promise((resolve) => child.once('exit', resolve)),
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ]);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  fs.rmSync(MEDIA_DIR, { recursive: true, force: true });
  if (mongoose.connection && mongoose.connection.readyState === 1) {
    await mongoose.disconnect();
  }
  if (process.env.MEDIA_STREAM_SELF_BOOT === '1') await dropDatabase();
});

function clientHeaders(token) {
  return token
    ? { key: CLIENT_KEY, Authorization: `Bearer ${token}` }
    : { key: CLIENT_KEY };
}

async function register(email) {
  const res = await fetch(`${BASE}/api/client/user/loginOrSignUp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: CLIENT_KEY },
    body: JSON.stringify({ name: 'L22 User', email, password: 'L22-Passw0rd!' }),
  });
  return { status: res.status, body: await res.json() };
}

function uniqueEmail(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.test`;
}

function guard(t) {
  if (!mongoose.connection || mongoose.connection.readyState !== 1) return t.skip('需要隔离库');
}

function parseStreamUrl(url) {
  const u = new URL(url, BASE);
  return `${u.pathname}${u.search}`;
}

async function readBody(res) {
  const buf = Buffer.from(await res.arrayBuffer());
  return buf;
}

test('直链边界：免费样片可匿名拖动，付费视频必须凭证', async (t) => {
  guard(t);
  // 免费样片：200 + Accept-Ranges + Range 206（首帧）
  const direct = await fetch(`${BASE}/uploads/${SAMPLE_REL}`);
  assert.equal(direct.status, 200, '免费样片应可匿名直读');
  assert.match(direct.headers.get('accept-ranges') || '', /bytes/);
  const head = await fetch(`${BASE}/uploads/${SAMPLE_REL}`, {
    headers: { Range: 'bytes=0-99' },
  });
  assert.equal(head.status, 206, 'Range 请求应返回 206');
  assert.equal(head.headers.get('content-range'), `bytes 0-99/${200 * 1024}`);
  const firstFrame = await readBody(head);
  assert.equal(firstFrame.length, 100);

  // 付费视频：直链 403，不交付字节
  const denied = await fetch(`${BASE}/uploads/${PAID_REL}`);
  assert.equal(denied.status, 403);
  const deniedJson = await denied.json();
  assert.equal(deniedJson.status, false);
});

test('token 门：未登录拒绝、未解锁拒绝、已解锁与 VIP 发凭证', async (t) => {
  guard(t);
  const anon = await fetch(
    `${BASE}/api/client/media/token?path=${encodeURIComponent(`/uploads/${PAID_REL}`)}`
  );
  assert.equal(anon.status, 401, '缺少客户端 key/登录应拒绝');

  const poor = await register(uniqueEmail('l22-poor'));
  assert.equal(poor.status, 200);
  const poorToken = poor.body.data.token;

  const forbidden = await fetch(
    `${BASE}/api/client/media/token?path=${encodeURIComponent(`/uploads/${PAID_REL}`)}`,
    { headers: clientHeaders(poorToken) }
  );
  assert.equal(forbidden.status, 403);
  const forbiddenJson = await forbidden.json();
  assert.equal(forbiddenJson.code, 'media_forbidden');
  assert.equal(forbiddenJson.playbackStatus, 'locked');

  // 已解锁用户
  const buyer = await register(uniqueEmail('l22-buyer'));
  const buyerId = buyer.body.data.user._id;
  await UnlockHistory.create({ user: buyerId, shortVideo: paidVideo._id, coinSpent: 50 });
  const okRes = await fetch(
    `${BASE}/api/client/media/token?path=${encodeURIComponent(`/uploads/${PAID_REL}`)}`,
    { headers: clientHeaders(buyer.body.data.token) }
  );
  assert.equal(okRes.status, 200);
  const okJson = await okRes.json();
  assert.equal(okJson.status, true);
  assert.match(okJson.data.url, /\/api\/client\/media\/stream\?token=/);
  assert.ok(okJson.data.expiresAt);

  // VIP 用户同样放行（会员权益）
  const vip = await register(uniqueEmail('l22-vip'));
  await User.updateOne(
    { _id: vip.body.data.user._id },
    { $set: { plan: 'monthly', planExpiry: new Date(Date.now() + 30 * 24 * 3600 * 1000) } }
  );
  const vipRes = await fetch(
    `${BASE}/api/client/media/token?path=${encodeURIComponent(`/uploads/${PAID_REL}`)}`,
    { headers: clientHeaders(vip.body.data.token) }
  );
  assert.equal(vipRes.status, 200, 'VIP 应可取得凭证');
  assert.equal((await vipRes.json()).status, true);
});

test('stream：Range 206/416 与首帧续播', async (t) => {
  guard(t);
  const buyer = await register(uniqueEmail('l22-stream'));
  await UnlockHistory.create({
    user: buyer.body.data.user._id,
    shortVideo: paidVideo._id,
    coinSpent: 50,
  });
  const tokenRes = await fetch(
    `${BASE}/api/client/media/token?path=${encodeURIComponent(`/uploads/${PAID_REL}`)}`,
    { headers: clientHeaders(buyer.body.data.token) }
  );
  const { data } = await tokenRes.json();
  const streamPath = parseStreamUrl(data.url);

  const prefix = await fetch(`${BASE}${streamPath}`, { headers: { Range: 'bytes=0-99' } });
  assert.equal(prefix.status, 206);
  assert.equal(prefix.headers.get('content-range'), `bytes 0-99/${120 * 1024}`);
  assert.equal((await readBody(prefix)).length, 100);

  const suffix = await fetch(`${BASE}${streamPath}`, { headers: { Range: 'bytes=-50' } });
  assert.equal(suffix.status, 206, '后缀范围（续播尾段）应返回 206');
  assert.equal(suffix.headers.get('content-range'), `bytes ${120 * 1024 - 50}-${120 * 1024 - 1}/${120 * 1024}`);
  assert.equal((await readBody(suffix)).length, 50);

  const invalid = await fetch(`${BASE}${streamPath}`, { headers: { Range: 'bytes=999999-' } });
  assert.equal(invalid.status, 416, '越界范围应返回 416');

  const full = await fetch(`${BASE}${streamPath}`);
  assert.equal(full.status, 200);
  assert.equal((await readBody(full)).length, 120 * 1024);

  // HEAD 不返回体
  const head = await fetch(`${BASE}${streamPath}`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal((await readBody(head)).length, 0);
});

test('stream：凭证不可伪造且作用域绑定单集', async (t) => {
  guard(t);
  const buyer = await register(uniqueEmail('l22-forgery'));
  await UnlockHistory.create({
    user: buyer.body.data.user._id,
    shortVideo: paidVideo._id,
    coinSpent: 50,
  });
  const tokenRes = await fetch(
    `${BASE}/api/client/media/token?path=${encodeURIComponent(`/uploads/${PAID_REL}`)}`,
    { headers: clientHeaders(buyer.body.data.token) }
  );
  const { data } = await tokenRes.json();

  const tamperedToken = `${data.token.slice(0, -2)}AA`;
  const tampered = await fetch(
    `${BASE}/api/client/media/stream?token=${encodeURIComponent(tamperedToken)}&path=${encodeURIComponent(`/uploads/${PAID_REL}`)}`
  );
  assert.equal(tampered.status, 401, '篡改凭证应被拒绝');

  // 用 paid 的凭证去要 sample 的路径：scope 不匹配
  const mismatch = await fetch(
    `${BASE}/api/client/media/stream?token=${encodeURIComponent(data.token)}&path=${encodeURIComponent(`/uploads/${SAMPLE_REL}`)}`
  );
  assert.equal(mismatch.status, 403, '凭证与路径不匹配应拒绝');

  // 伪造签名段
  const forged = await fetch(
    `${BASE}/api/client/media/stream?token=${encodeURIComponent('eyJ2IjoxfQ.Zm9v')}&path=${encodeURIComponent(`/uploads/${PAID_REL}`)}`
  );
  assert.equal(forged.status, 401);
});
