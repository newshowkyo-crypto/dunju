'use strict';

/**
 * L42 账号验证、一次性找回与举报结案回归。
 *
 * 集成层（隔离库 lumedrama_test_l42_verify、端口 18142）：
 *   - 新注册账号默认未验证；请求验证邮件在无真实通道时返回 delivered=false（不虚假成功）；
 *   - 验证令牌一次性：过期/复用均被拒，且不得改变账户状态；
 *   - 找回密码令牌一次性：过期不更新密码，重置后会话版本自增（旧令牌失效）；
 *   - 后台 forgotPassword 中性回应，不泄露邮箱是否存在；已知邮箱签发带用途/有效期的令牌；
 *   - 举报落库并可由后台分派、结案，timeline 可审计。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const mongoose = require('mongoose');

const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');

const API_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.L42_API_PORT || 18142);
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l42_verify');
const CLIENT_KEY = 'l42-client-key-0123456789';
const ADMIN_KEY = 'l42-admin-key-0123456789';
const JWT_SECRET = 'l42-integration-secret-0123456789';
const PASSWORD = 'VerifyPassw0rd!42';

let child = null;

async function apiFetch(route, { method = 'GET', token = '', key = CLIENT_KEY, body, query } = {}) {
  const url = new URL(`${BASE}/api/client${route}`);
  if (query) for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      key,
      ...(token ? { Authorization: token } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function adminFetch(route, { method = 'GET', token = '', body, query } = {}) {
  const url = new URL(`${BASE}/api/admin/admin${route}`);
  if (query) for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      key: ADMIN_KEY,
      ...(token ? { Authorization: token } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

function outboxTokens() {
  const EmailOutbox = require(path.join(API_DIR, 'models', 'EmailOutbox'));
  return EmailOutbox.find({}).sort({ createdAt: 1 }).lean()
    .then((rows) => rows.map((row) => ({
      to: row.to,
      purpose: row.purpose,
      token: (String(row.text).match(/token=([^&\s]+)/) || [])[1] || '',
    })));
}

before(async () => {
  // 使用默认连接，保证测试进程内的模型与 API 子进程指向同一隔离库
  await connectTestMongoose(MONGO_URI);
  await dropGuarded(mongoose.connection);
  child = spawn(process.execPath, ['server.js'], {
    cwd: API_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      MONGO_URI,
      NODE_ENV: 'test',
      // L94：隔离测试显式注入各自站点源，邮件链接不再回退 API/任意本机地址。
      FRONTEND_URL: 'http://127.0.0.1:82',
      ADMIN_URL: 'http://127.0.0.1:83',
      CLIENT_KEY,
      ADMIN_KEY,
      JWT_SECRET,
      MEDIA_CREDENTIAL_SECRET: 'l42-media-secret-0123456789',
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

async function register(email) {
  const res = await apiFetch('/user/loginOrSignUp', {
    method: 'POST',
    body: { name: 'Verify User', email, password: PASSWORD },
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.status, true, JSON.stringify(res.body));
  return res.body.data;
}

test('L42 注册默认未验证；无真实通道时验证请求如实返回未投递', async () => {
  const data = await register(`fresh_${Date.now()}@example.test`);
  assert.equal(data.user.emailVerified, false);

  const req = await apiFetch('/user/resendVerificationEmail', { method: 'POST', token: data.token });
  assert.equal(req.body.status, true);
  assert.equal(req.body.data.delivered, false, '未配置真实通道不得报告已投递');

  const tokens = await outboxTokens();
  const mine = tokens.filter((t) => t.to === data.user.email && t.purpose === 'verify');
  assert.equal(mine.length, 1);
  assert.ok(mine[0].token.length > 20);
});

test('L42 验证令牌一次性：成功后重复使用被拒且不改变状态', async () => {
  const data = await register(`verify_${Date.now()}@example.test`);
  const req = await apiFetch('/user/resendVerificationEmail', { method: 'POST', token: data.token });
  const [record] = (await outboxTokens()).filter((t) => t.to === data.user.email && t.purpose === 'verify').slice(-1);

  const ok = await apiFetch('/user/verifyEmail', { method: 'POST', body: { token: record.token } });
  assert.equal(ok.body.status, true);
  const profile = await apiFetch('/user/fetchProfile', { token: data.token });
  assert.equal(profile.body.data.emailVerified, true);

  const reuse = await apiFetch('/user/verifyEmail', { method: 'POST', body: { token: record.token } });
  assert.equal(reuse.body.status, false);
  const after = await apiFetch('/user/fetchProfile', { token: data.token });
  assert.equal(after.body.data.emailVerified, true);
});

test('L42 过期验证/找回令牌不更新账户', async () => {
  const data = await register(`expired_${Date.now()}@example.test`);
  const EmailToken = require(path.join(API_DIR, 'models', 'EmailToken'));
  const crypto = require('node:crypto');
  const expired = crypto.randomBytes(32).toString('base64url');
  await EmailToken.create({
    tokenHash: crypto.createHash('sha256').update(expired).digest('hex'),
    kind: 'user',
    targetId: data.user._id,
    purpose: 'reset',
    email: data.user.email,
    credentialVersion: Number(data.user.credentialVersion ?? 0),
    expiresAt: new Date(Date.now() - 1000),
  });

  const reset = await apiFetch('/user/resetPassword', {
    method: 'POST',
    body: { token: expired, newPassword: 'NewPassw0rd!42' },
  });
  assert.equal(reset.body.status, false, '过期令牌必须被拒绝');

  const User = require(path.join(API_DIR, 'models', 'User'));
  const user = await User.findById(data.user._id).lean();
  assert.notEqual(user.password, 'NewPassw0rd!42');
  const oldLogin = await apiFetch('/user/loginOrSignUp', {
    method: 'POST',
    body: { email: data.user.email, password: PASSWORD },
  });
  assert.equal(oldLogin.body.status, true, '原密码仍可用');
});

test('L42 找回密码：未知邮箱中性回应；令牌一次性且重置后旧会话失效', async () => {
  const unknown = await apiFetch('/user/forgotPassword', {
    method: 'POST',
    body: { email: `nobody_${Date.now()}@example.test` },
  });
  assert.equal(unknown.body.status, true, '不得泄露邮箱是否存在');

  const email = `reset_${Date.now()}@example.test`;
  const data = await register(email);
  const before = await apiFetch('/user/fetchProfile', { token: data.token });
  assert.equal(before.status, 200);

  const forgot = await apiFetch('/user/forgotPassword', { method: 'POST', body: { email } });
  assert.equal(forgot.body.status, true);
  const [record] = (await outboxTokens()).filter((t) => t.to === email && t.purpose === 'reset').slice(-1);
  assert.ok(record.token, '应签发一次性重置令牌');

  const reset = await apiFetch('/user/resetPassword', {
    method: 'POST',
    body: { token: record.token, newPassword: 'RotatedPassw0rd!42' },
  });
  assert.equal(reset.body.status, true, JSON.stringify(reset.body));

  const replay = await apiFetch('/user/resetPassword', {
    method: 'POST',
    body: { token: record.token, newPassword: 'AnotherPassw0rd!42' },
  });
  assert.equal(replay.body.status, false, '重置令牌必须一次性');

  const oldSession = await apiFetch('/user/fetchProfile', { token: data.token });
  assert.equal(oldSession.body.status, false, '重置后旧会话必须失效');

  const relogin = await apiFetch('/user/loginOrSignUp', {
    method: 'POST',
    body: { email, password: 'RotatedPassw0rd!42' },
  });
  assert.equal(relogin.body.status, true, '新密码可登录');
});

test('L42 后台忘记密码：中性回应且不泄露；已知邮箱签发带用途令牌', async () => {
  // L80：URL query 不得传邮箱，只接受请求体
  const unknown = await adminFetch('/forgotPassword', {
    method: 'POST',
    body: { email: `admin_missing_${Date.now()}@example.test` },
  });
  assert.equal(unknown.body.status, true);
  assert.match(unknown.body.message, /如果|存在|reset|sent/i);

  const Admin = require(path.join(API_DIR, 'models', 'Admin'));
  const email = `admin_${Date.now()}@example.test`;
  await Admin.create({ name: 'Reports Admin', email, password: PASSWORD });
  const known = await adminFetch('/forgotPassword', { method: 'POST', body: { email } });
  assert.equal(known.body.status, true);
  const tokens = await outboxTokens();
  const mine = tokens.filter((t) => t.to === email && t.purpose === 'reset');
  assert.equal(mine.length, 1, '后台应签发 reset 令牌');
});

test('L42 举报落库并可在后台分派、结案审计', async () => {
  const email = `report_${Date.now()}@example.test`;
  const data = await register(email);
  const ShortVideo = require(path.join(API_DIR, 'models', 'ShortVideo'));
  const video = await ShortVideo.create({ title: 'Report Target', region: 'US' });

  const report = await apiFetch('/report/reportByUser', {
    method: 'POST',
    token: data.token,
    body: { type: 'video', reportReason: '侵权内容', videoId: String(video._id) },
  });
  assert.equal(report.body.status, true, JSON.stringify(report.body));
  assert.ok(report.body.data.reportId, '举报必须落库并返回 reportId');

  const Report = require(path.join(API_DIR, 'models', 'Report'));
  const stored = await Report.findById(report.body.data.reportId).lean();
  assert.equal(stored.status, 'open');
  assert.equal(stored.userId.toString(), data.user._id);

  const Admin = require(path.join(API_DIR, 'models', 'Admin'));
  const adminEmail = `admin_report_${Date.now()}@example.test`;
  await Admin.create({ name: 'Report Admin', email: adminEmail, password: PASSWORD });
  const login = await adminFetch('/login', { method: 'POST', body: { email: adminEmail, password: PASSWORD } });
  assert.equal(login.body.status, true);
  const adminToken = login.body.token;

  const list = await adminFetch('/reports', { token: adminToken });
  assert.equal(list.body.status, true);
  assert.ok(list.body.data.some((r) => r._id === report.body.data.reportId));

  const assign = await adminFetch(`/reports/${report.body.data.reportId}/assign`, {
    method: 'POST',
    token: adminToken,
    body: { note: '分派审核' },
  });
  assert.equal(assign.body.status, true);
  const close = await adminFetch(`/reports/${report.body.data.reportId}/close`, {
    method: 'POST',
    token: adminToken,
    body: { note: '确认违规并下架' },
  });
  assert.equal(close.body.status, true);

  const final = await Report.findById(report.body.data.reportId).lean();
  assert.equal(final.status, 'closed');
  const actions = final.timeline.map((e) => e.action);
  assert.ok(actions.includes('assign') && actions.includes('close'));
});

test('管理端能翻到第 201 条举报，筛选、检索与并发分派不遗漏也不重复', async () => {
  const Report = require('../models/Report');
  const Admin = require('../models/Admin');
  const email = 'queue@example.test';
  await Admin.create({ name: 'Queue Admin', email, password: PASSWORD });
  const login = await adminFetch('/login', { method: 'POST', body: { email, password: PASSWORD } });
  const token = login.body.token;
  const userId = new mongoose.Types.ObjectId();
  const rows = await Report.insertMany(Array.from({ length: 201 }, (_, i) => ({
    userId, type: 'series', reason: 'Queue [' + i + ']', createdAt: new Date(1_700_000_000_000 + i),
  })));
  const query = { status: 'open', limit: 20, start: 11 };
  const last = await adminFetch('/reports', { token, query });
  assert.equal(last.body.total, 201);
  assert.equal(last.body.data.length, 1);
  const id = String(rows[0]._id);
  assert.equal(last.body.data[0]._id, id);
  assert.equal(last.body.counts.open, 201);
  const found = await adminFetch('/reports', { token, query: { q: '[0]' } });
  assert.deepEqual(found.body.data.map((row) => row._id), [id]);
  const assign = () => adminFetch('/reports/' + id + '/assign', { method: 'POST', token, body: { note: '复核' } });
  const attempts = await Promise.all([assign(), assign()]);
  assert.equal(attempts.filter((r) => r.body.status).length, 1);
  assert.equal((await Report.findById(id)).timeline.length, 1);
  const filtered = await adminFetch('/reports', { token, query: { q: id, status: 'assigned' } });
  assert.equal(filtered.body.counts.open, 0);
  assert.equal(filtered.body.total, 1);
  assert.equal(filtered.body.data[0].status, 'assigned');
});
