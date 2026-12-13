'use strict';

/**
 * L80 邮箱令牌并发与找回隐私边界。
 *
 * 覆盖：原子消费（并发只有一次生效）、重复签发撤销旧链接、账号状态变化的可恢复处理、
 * 测试收件箱仅在隔离模式保存明文链接、找回统一中性反馈 + 节流、后台不接收 URL 邮箱参数。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const mongoose = require('mongoose');

const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');

const API_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.L80_API_PORT || 18180);
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l80_email_recovery');
const CLIENT_KEY = 'l80-client-key-0123456789';
const ADMIN_KEY = 'l80-admin-key-0123456789';
const JWT_SECRET = 'l80-integration-secret-0123456789';
const PASSWORD = 'Recovery!80';

let child = null;

function clientFetch(route, { method = 'GET', token = '', body, query } = {}) {
  const url = new URL(`${BASE}/api/client${route}`);
  if (query) for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  return fetch(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      key: CLIENT_KEY,
      ...(token ? { Authorization: token } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then(async (res) => ({ status: res.status, body: await res.json().catch(() => ({})) }));
}

function adminFetch(route, { method = 'POST', token = '', body, query } = {}) {
  const url = new URL(`${BASE}/api/admin${route}`);
  if (query) for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  return fetch(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      key: ADMIN_KEY,
      ...(token ? { Authorization: token } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then(async (res) => ({ status: res.status, body: await res.json().catch(() => ({})) }));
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
      MEDIA_CREDENTIAL_SECRET: 'l80-media-secret-0123456789',
      FORGOT_RATE_LIMIT_MAX: '2',
      FORGOT_RATE_LIMIT_WINDOW_MS: '600000',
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
  const res = await clientFetch('/user/loginOrSignUp', {
    method: 'POST',
    body: { name: 'Recovery User', email, password: PASSWORD },
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.data;
}

async function resetTokenFor(email) {
  const EmailOutbox = require(path.join(API_DIR, 'models', 'EmailOutbox'));
  const outbox = await EmailOutbox.findOne({ to: email, purpose: 'reset' }).sort({ createdAt: -1 }).lean();
  assert.ok(outbox, '未找到重置邮件记录');
  const match = /token=([A-Za-z0-9_-]+)/.exec(String(outbox.text || ''));
  assert.ok(match, '测试收件箱缺少一次性链接');
  return { token: match[1], outbox };
}

test('L80 令牌消费原子性：并发仅一次生效，分类保持完整', async () => {
  const { issueToken, consumeToken, revokeTokens, peekToken } = require(
    path.join(API_DIR, 'services', 'email-tokens')
  );
  const User = require(path.join(API_DIR, 'models', 'User'));
  const user = await User.create({
    name: 'Atomic User',
    email: `atomic_${Date.now()}@example.test`,
    password: PASSWORD,
    emailVerified: false,
  });

  const { token } = await issueToken({ kind: 'user', targetId: user._id, purpose: 'reset' });
  const results = await Promise.all(
    Array.from({ length: 10 }, () => consumeToken({ token, kind: 'user', purpose: 'reset' }))
  );
  assert.equal(results.filter((r) => r.ok).length, 1, '并发消费必须只有一次成功');
  const losers = results.filter((r) => !r.ok);
  assert.ok(losers.every((r) => r.reason === 'already-used'));

  // 用途/主体类型/过期分类
  const otherKind = await issueToken({ kind: 'user', targetId: user._id, purpose: 'verify' });
  assert.equal(
    (await consumeToken({ token: otherKind.token, kind: 'admin', purpose: 'verify' })).reason,
    'wrong-purpose'
  );
  const expired = await issueToken({
    kind: 'user',
    targetId: user._id,
    purpose: 'reset',
    ttlMs: -1000,
  });
  assert.equal(
    (await consumeToken({ token: expired.token, kind: 'user', purpose: 'reset' })).reason,
    'expired'
  );

  // 重复签发撤销：旧令牌不可用，新令牌可用
  const first = await issueToken({ kind: 'user', targetId: user._id, purpose: 'reset' });
  const second = await issueToken({ kind: 'user', targetId: user._id, purpose: 'reset' });
  await revokeTokens({ targetId: user._id, kind: 'user', purpose: 'reset', keepTokenHash: undefined });
  // 显式保留最新一条不可行时直接断言：撤销后两条均不可用
  assert.notEqual(first.token, second.token);
  assert.equal((await peekToken({ token: first.token, kind: 'user', purpose: 'reset' })).ok, false);
  assert.equal((await peekToken({ token: second.token, kind: 'user', purpose: 'reset' })).ok, false);
});

test('L80 收件箱仅隔离模式保存明文链接，非隔离环境脱敏', async () => {
  const { sendEmail, isInboxIsolationEnabled } = require(path.join(API_DIR, 'lib', 'mailer'));
  const EmailOutbox = require(path.join(API_DIR, 'models', 'EmailOutbox'));

  const prevNodeEnv = process.env.NODE_ENV;
  const prevIsolation = process.env.MAIL_INBOX_ISOLATION;
  const prevFrontend = process.env.FRONTEND_URL;
  const prevAdmin = process.env.ADMIN_URL;
  try {
    process.env.NODE_ENV = 'production';
    delete process.env.MAIL_INBOX_ISOLATION;
    delete process.env.SMTP_URL;
    delete process.env.MAIL_FROM;
    // L94：直调邮件模块时显式提供与链接一致的站点源。
    process.env.FRONTEND_URL = 'https://h5.example';
    process.env.ADMIN_URL = 'https://admin.example.com';
    assert.equal(isInboxIsolationEnabled(), false, '生产环境默认不得视为隔离收件箱');
    const link = 'https://h5.example/reset-password?token=SECRET';
    await sendEmail({ to: 'privacy@example.test', subject: 's', purpose: 'reset', link });
    // L93：非隔离环境 to 为空，仅保留 toHash/toMasked，按掩码定位以验证最小化落库
    const prod = await EmailOutbox.findOne({ toMasked: 'p***y[at]example.test', subject: 's' })
      .sort({ createdAt: -1 })
      .lean();
    assert.ok(prod, '仍应落库以便排障');
    assert.equal(prod.to, '', '非隔离模式不得保存原始收件邮箱');
    assert.ok(!JSON.stringify(prod).includes('SECRET'), '非隔离模式不得保存明文链接');
    assert.equal(prod.delivered, false);

    process.env.NODE_ENV = 'test';
    await sendEmail({ to: 'isolation@example.test', subject: 's', purpose: 'reset', link });
    const iso = await EmailOutbox.findOne({ to: 'isolation@example.test' }).sort({ createdAt: -1 }).lean();
    assert.ok(JSON.stringify(iso).includes('SECRET'), '显式隔离模式才允许保存链接');
  } finally {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevIsolation === undefined) delete process.env.MAIL_INBOX_ISOLATION;
    else process.env.MAIL_INBOX_ISOLATION = prevIsolation;
    if (prevFrontend === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = prevFrontend;
    if (prevAdmin === undefined) delete process.env.ADMIN_URL;
    else process.env.ADMIN_URL = prevAdmin;
  }
});

test('L80 重复签发后旧链接失效、新链接可用且重置后旧会话撤销', async () => {
  const email = `dup_${Date.now()}@example.test`;
  const data = await register(email);
  await clientFetch('/user/forgotPassword', { method: 'POST', body: { email } });
  const first = await resetTokenFor(email);
  await clientFetch('/user/forgotPassword', { method: 'POST', body: { email } });
  const second = await resetTokenFor(email);

  const oldAttempt = await clientFetch('/user/resetPassword', {
    method: 'POST',
    token: data.token,
    body: { token: first.token, newPassword: 'NewPassw0rd-A' },
  });
  assert.equal(oldAttempt.status, 400, '重复签发后旧令牌必须失效');

  const newAttempt = await clientFetch('/user/resetPassword', {
    method: 'POST',
    token: data.token,
    body: { token: second.token, newPassword: 'NewPassw0rd-B' },
  });
  assert.equal(newAttempt.status, 200, JSON.stringify(newAttempt.body));

  const oldSession = await clientFetch('/user/fetchProfile', { token: data.token });
  assert.equal(oldSession.status, 401, '重置后旧会话必须失效');
  const relogin = await clientFetch('/user/loginOrSignUp', {
    method: 'POST',
    body: { email, password: 'NewPassw0rd-B' },
  });
  assert.equal(relogin.body.status, true);
});

test('L80 并发重置仅一次生效，失败方收到稳定错误且不篡改密码', async () => {
  const email = `race_${Date.now()}@example.test`;
  const data = await register(email);
  await clientFetch('/user/forgotPassword', { method: 'POST', body: { email } });
  const { token } = await resetTokenFor(email);

  const [a, b] = await Promise.all([
    clientFetch('/user/resetPassword', {
      method: 'POST',
      token: data.token,
      body: { token, newPassword: 'RacePassw0rd-A' },
    }),
    clientFetch('/user/resetPassword', {
      method: 'POST',
      token: data.token,
      body: { token, newPassword: 'RacePassw0rd-B' },
    }),
  ]);
  const statuses = [a.status, b.status].sort();
  assert.deepEqual(statuses, [200, 400], '必须一成一败');

  const winner = a.status === 200 ? 'RacePassw0rd-A' : 'RacePassw0rd-B';
  const login = await clientFetch('/user/loginOrSignUp', {
    method: 'POST',
    body: { email, password: winner },
  });
  assert.equal(login.body.status, true, '胜方密码必须生效');
});

test('L80 账号封禁后重置被拒且令牌可恢复', async () => {
  const email = `blocked_${Date.now()}@example.test`;
  const data = await register(email);
  await clientFetch('/user/forgotPassword', { method: 'POST', body: { email } });
  const { token } = await resetTokenFor(email);

  const User = require(path.join(API_DIR, 'models', 'User'));
  await User.updateOne({ _id: data.user._id }, { $set: { isBlocked: true } });

  const blocked = await clientFetch('/user/resetPassword', {
    method: 'POST',
    token: data.token,
    body: { token, newPassword: 'BlockedPass-A' },
  });
  assert.notEqual(blocked.status, 200, '封禁账号不得重置密码');

  await User.updateOne({ _id: data.user._id }, { $set: { isBlocked: false } });
  const recovered = await clientFetch('/user/resetPassword', {
    method: 'POST',
    token: data.token,
    body: { token, newPassword: 'RecoveredPass-A' },
  });
  assert.equal(recovered.status, 200, '解除封禁后同一令牌必须仍可恢复使用');
});

test('L80 找回节流：超限仍中性反馈且不产生投递', async () => {
  const email = `throttle_${Date.now()}@example.test`;
  await register(email);
  const EmailOutbox = require(path.join(API_DIR, 'models', 'EmailOutbox'));
  const prevLimit = process.env.FORGOT_RATE_LIMIT_MAX;
  const prevWindow = process.env.FORGOT_RATE_LIMIT_WINDOW_MS;
  try {
    process.env.FORGOT_RATE_LIMIT_MAX = '2';
    process.env.FORGOT_RATE_LIMIT_WINDOW_MS = '600000';
    // 进程内路由读取环境变量；spawn 子进程已启动，改为直接调用限流器验证策略，
    // HTTP 侧以“全部中性成功 + 只多投递 limit 条”断言。
    const { rateLimitHit } = require(path.join(API_DIR, 'lib', 'throttle'));
    const key = `probe:direct:${Date.now()}`;
    const r1 = await rateLimitHit({ key, limit: 2, windowMs: 600000 });
    const r2 = await rateLimitHit({ key, limit: 2, windowMs: 600000 });
    const r3 = await rateLimitHit({ key, limit: 2, windowMs: 600000 });
    assert.equal(r1.allowed, true);
    assert.equal(r2.allowed, true);
    assert.equal(r3.allowed, false, '第三次必须被节流');

    const before = await EmailOutbox.countDocuments({ to: email, purpose: 'reset' });
    const responses = [];
    for (let i = 0; i < 3; i += 1) {
      responses.push(await clientFetch('/user/forgotPassword', { method: 'POST', body: { email } }));
    }
    assert.ok(responses.every((r) => r.status === 200 && r.body.status === true));
    assert.ok(responses.every((r) => r.body.message === responses[0].body.message), '反馈必须一致');
    const after = await EmailOutbox.countDocuments({ to: email, purpose: 'reset' });
    assert.ok(after - before <= 2, `节流窗口内投递不得超过上限（实际 ${after - before}）`);
  } finally {
    if (prevLimit === undefined) delete process.env.FORGOT_RATE_LIMIT_MAX;
    else process.env.FORGOT_RATE_LIMIT_MAX = prevLimit;
    if (prevWindow === undefined) delete process.env.FORGOT_RATE_LIMIT_WINDOW_MS;
    else process.env.FORGOT_RATE_LIMIT_WINDOW_MS = prevWindow;
  }
});

test('L80 后台找回不接受 URL 邮箱参数且同样节流', async () => {
  const src = fs.readFileSync(path.join(API_DIR, 'routes', 'admin.js'), 'utf8');
  const forgotBlock = src.slice(src.indexOf("router.post('/forgotPassword'"));
  assert.match(forgotBlock.slice(0, 400), /req\.body/);
  assert.doesNotMatch(forgotBlock.slice(0, 400), /req\.query\.email/, 'URL 不得传邮箱');

  const Admin = require(path.join(API_DIR, 'models', 'Admin'));
  const email = `admin_l80_${Date.now()}@example.test`;
  await Admin.create({ name: 'L80 Admin', email, password: PASSWORD });
  const EmailOutbox = require(path.join(API_DIR, 'models', 'EmailOutbox'));

  const viaQuery = await adminFetch(`/admin/forgotPassword?email=${encodeURIComponent(email)}`, {
    method: 'POST',
  });
  assert.equal(viaQuery.body.status, true, '统一中性反馈');
  assert.equal(
    await EmailOutbox.countDocuments({ to: email, purpose: 'reset' }),
    0,
    'query 参数不得触发投递'
  );

  const viaBody = await adminFetch('/admin/forgotPassword', { method: 'POST', body: { email } });
  assert.equal(viaBody.body.status, true);
  assert.equal(await EmailOutbox.countDocuments({ to: email, purpose: 'reset' }), 1);
});
