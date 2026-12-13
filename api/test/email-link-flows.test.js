'use strict';

/**
 * L81 邮件落地链路契约（隔离库 lumedrama_test_l81_links、端口 18190）：
 *   - H5 验证改为显式 POST：GET 不得消费令牌，POST 才生效且一次性；
 *   - 后台凭一次性 reset 令牌完成重置并撤销旧会话；复用被拒。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const mongoose = require('mongoose');

const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');

const API_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.L81_API_PORT || 18190);
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l81_links');
const CLIENT_KEY = 'l81-client-key-0123456789';
const ADMIN_KEY = 'l81-admin-key-0123456789';
const JWT_SECRET = 'l81-integration-secret-0123456789';
const PASSWORD = 'LinkPassw0rd!42';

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
      kind: row.kind,
      token: (String(row.text).match(/token=([^&\s]+)/) || [])[1] || '',
    })));
}

before(async () => {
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
      MEDIA_CREDENTIAL_SECRET: 'l81-media-secret-0123456789',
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
    body: { name: 'Link User', email, password: PASSWORD },
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.status, true, JSON.stringify(res.body));
  return res.body.data;
}

test('L81 GET 验证不消费令牌，POST 显式确认才生效且一次性', async () => {
  const data = await register(`l81_${Date.now()}@example.test`);
  const req = await apiFetch('/user/resendVerificationEmail', { method: 'POST', token: data.token });
  const [record] = (await outboxTokens()).filter(
    (t) => t.to === data.user.email && t.purpose === 'verify'
  ).slice(-1);

  // GET 仅提示，不得改变状态
  const preview = await apiFetch(`/user/verifyEmail?token=${encodeURIComponent(record.token)}`, {
    token: data.token,
  });
  assert.equal(preview.body.status, false);
  const unchanged = await apiFetch('/user/fetchProfile', { token: data.token });
  assert.equal(unchanged.body.data.emailVerified, false, 'GET 预览不得消费令牌');

  const ok = await apiFetch('/user/verifyEmail', {
    method: 'POST',
    token: data.token,
    body: { token: record.token, confirm: true },
  });
  assert.equal(ok.body.status, true);
  const verified = await apiFetch('/user/fetchProfile', { token: data.token });
  assert.equal(verified.body.data.emailVerified, true);

  const reuse = await apiFetch('/user/verifyEmail', {
    method: 'POST',
    token: data.token,
    body: { token: record.token, confirm: true },
  });
  assert.equal(reuse.body.status, false, '验证令牌必须一次性');
});

test('L81 后台凭一次性 reset 令牌重置并撤销旧会话', async () => {
  const Admin = require(path.join(API_DIR, 'models', 'Admin'));
  const email = `l81_admin_${Date.now()}@example.test`;
  const admin = await Admin.create({ name: 'L81 Admin', email, password: PASSWORD });

  const login = await adminFetch('/login', { method: 'POST', body: { email, password: PASSWORD } });
  assert.equal(login.body.status, true);
  const oldToken = login.body.token;

  const forgot = await adminFetch('/forgotPassword', { method: 'POST', body: { email } });
  assert.equal(forgot.body.status, true);
  const [record] = (await outboxTokens()).filter(
    (t) => t.to === email && t.purpose === 'reset'
  ).slice(-1);
  assert.ok(record.token, '后台应签发 reset 令牌');

  const reset = await adminFetch('/resetPassword', {
    method: 'POST',
    body: { token: record.token, newPassword: 'NewLinkPass!42' },
  });
  assert.equal(reset.body.status, true, JSON.stringify(reset.body));

  const oldSession = await adminFetch('/getProfile', { token: oldToken });
  assert.notEqual(oldSession.body.status, true, '重置后旧后台会话必须失效');

  const reuse = await adminFetch('/resetPassword', {
    method: 'POST',
    body: { token: record.token, newPassword: 'AnotherPass!42' },
  });
  assert.equal(reuse.body.status, false, 'reset 令牌必须一次性');

  const relogin = await adminFetch('/login', {
    method: 'POST',
    body: { email, password: 'NewLinkPass!42' },
  });
  assert.equal(relogin.body.status, true, '新密码必须可登录');
  assert.notEqual(admin._id.toString(), '');
});
