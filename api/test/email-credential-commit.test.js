'use strict';

/**
 * L106 邮件凭证与账号变更的最终提交语义（隔离库 lumedrama_test_l106_email_credential_commit、端口 18196）。
 *
 * 覆盖：
 *   - 最终账号写入同时校验提交时邮箱、有效 credentialVersion 与账号状态；
 *   - 管理员改密把口令、会话版本与凭证版本收敛为单次原子提交；
 *   - 跨用途（verify/reset）新签发触发全局撤销，旧凭证留审计痕迹且不可复活；
 *   - 确定未写入与结果待确认使用不同恢复策略，恢复必须携带完整消费标识；
 *   - 旧会话撤销、历史账号兼容、封禁解除后可继续。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('path');
const mongoose = require('mongoose');

const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');
const { recoverWriteOutcome, snapshotOf, PUBLIC_COMMIT_ERROR } = require('../lib/credential-commit');
const { commitAccountWrite } = require('../services/account-credentials');

const API_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.L106_API_PORT || 18196);
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l106_email_credential_commit');
const CLIENT_KEY = 'l106-client-key-0123456789';
const ADMIN_KEY = 'l106-admin-key-0123456789';
const JWT_SECRET = 'l106-integration-secret-0123456789';
const PASSWORD = 'Credential!80';

let child = null;

async function clientFetch(route, { method = 'GET', token = '', body, query } = {}) {
  const url = new URL(`${BASE}/api/client${route}`);
  if (query) for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      key: CLIENT_KEY,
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
      // L94：隔离测试显式注入各自站点源。
      FRONTEND_URL: 'http://127.0.0.1:82',
      ADMIN_URL: 'http://127.0.0.1:83',
      CLIENT_KEY,
      ADMIN_KEY,
      JWT_SECRET,
      MEDIA_CREDENTIAL_SECRET: 'l106-media-secret-0123456789',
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

async function register(email, password = PASSWORD) {
  const res = await clientFetch('/user/loginOrSignUp', {
    method: 'POST',
    body: { name: 'Credential User', email, password },
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.status, true, JSON.stringify(res.body));
  return res.body.data;
}

async function createAdmin(email, password = PASSWORD) {
  const Admin = require(path.join(API_DIR, 'models', 'Admin'));
  return Admin.create({ name: 'L106 Admin', email, password });
}

async function outboxTokens(email, purpose) {
  const EmailOutbox = require(path.join(API_DIR, 'models', 'EmailOutbox'));
  return EmailOutbox.find({ to: email, purpose }).sort({ createdAt: 1 }).lean()
    .then((rows) => rows.map((row) => (String(row.text).match(/token=([^&\s]+)/) || [])[1] || ''));
}

test('L106 恢复判定：确定未写入可恢复，版本/邮箱推进或提交标记变化为待确认', () => {
  const before = { email: 'a@example.test', credentialVersion: 3 };
  assert.deepEqual(
    recoverWriteOutcome({ before, after: { ...before }, writeError: new Error('boom') }),
    { action: 'restore', reason: 'write-confirmed-not-applied' }
  );
  assert.equal(
    recoverWriteOutcome({
      before,
      after: { ...before, credentialVersion: 4 },
      writeError: new Error('boom'),
    }).action,
    'unknown'
  );
  assert.equal(
    recoverWriteOutcome({
      before,
      after: { ...before, email: 'b@example.test' },
      writeError: new Error('boom'),
    }).action,
    'unknown'
  );
  assert.equal(
    recoverWriteOutcome({
      before: { ...before, emailVerified: false },
      after: { ...before, emailVerified: true },
      writeError: new Error('boom'),
      markers: ['emailVerified'],
    }).action,
    'unknown'
  );
  assert.equal(recoverWriteOutcome({ before, after: { ...before } }).action, 'applied');
  assert.equal(snapshotOf(null), null);
});

test('L106 提交助手：过滤绑定邮箱/版本/状态，并按结果分类', async () => {
  const expected = { targetId: new mongoose.Types.ObjectId(), email: 'c@example.test', credentialVersion: 2 };
  const baseFilter = {
    _id: expected.targetId,
    email: expected.email,
    credentialVersion: 2,
  };

  const applied = await commitAccountWrite({
    Model: {
      findOneAndUpdate: async () => ({ ...expected, password: 'x' }),
      findById: async () => null,
    },
    expected,
    update: { $set: { password: 'x' } },
  });
  assert.equal(applied.outcome, 'applied');

  let capturedFilter = null;
  const blocked = await commitAccountWrite({
    Model: {
      findOneAndUpdate: async (filter) => {
        capturedFilter = filter;
        return null;
      },
      findById: async () => ({ _id: expected.targetId, email: expected.email, credentialVersion: 2, isBlocked: true }),
    },
    expected,
    stateCondition: { isBlocked: { $ne: true } },
    update: { $set: { password: 'x' } },
  });
  assert.equal(blocked.outcome, 'definite-not-written');
  assert.equal(blocked.reason, 'state-changed');
  assert.deepEqual(capturedFilter, { ...baseFilter, isBlocked: { $ne: true } });

  const stale = await commitAccountWrite({
    Model: {
      findOneAndUpdate: async () => null,
      findById: async () => ({ _id: expected.targetId, email: 'changed@example.test', credentialVersion: 9 }),
    },
    expected,
    update: { $set: { password: 'x' } },
  });
  assert.equal(stale.outcome, 'stale-binding');

  const writeError = new Error('connection lost');
  const confirmedMissing = await commitAccountWrite({
    Model: {
      findOneAndUpdate: async () => {
        throw writeError;
      },
      findById: async () => ({ _id: expected.targetId, email: expected.email, credentialVersion: 2 }),
    },
    expected,
    update: { $set: { password: 'x' } },
  });
  assert.equal(confirmedMissing.outcome, 'definite-not-written');
  assert.equal(confirmedMissing.error, writeError);

  const unknown = await commitAccountWrite({
    Model: {
      findOneAndUpdate: async () => {
        throw writeError;
      },
      findById: async () => ({ _id: expected.targetId, email: expected.email, credentialVersion: 5 }),
    },
    expected,
    update: { $set: { password: 'x' } },
  });
  assert.equal(unknown.outcome, 'unknown');
});

test('L106 恢复必须携带完整消费标识，缺失或错位一律拒绝', async () => {
  const { issueToken, consumeToken, restoreToken, peekToken } = require(
    path.join(API_DIR, 'services', 'email-tokens')
  );
  const User = require(path.join(API_DIR, 'models', 'User'));
  const user = await User.create({
    name: 'Restore Identity',
    email: `l106_restore_${Date.now()}@example.test`,
    password: PASSWORD,
    emailVerified: true,
  });
  const { token, credentialVersion } = await issueToken({
    kind: 'user',
    targetId: user._id,
    purpose: 'reset',
    supersede: true,
  });
  const consumed = await consumeToken({ token, kind: 'user', purpose: 'reset' });
  assert.equal(consumed.ok, true);

  assert.equal(await restoreToken({ token }), false, '缺少 consumedAt 不得恢复');
  assert.equal(
    await restoreToken({ token, consumedAt: new Date(Date.now() + 5000), credentialVersion }),
    false,
    'consumedAt 与实际消费不符不得恢复'
  );
  assert.equal(
    await restoreToken({ token, consumedAt: consumed.doc.consumedAt }),
    false,
    '缺少 credentialVersion 不得恢复'
  );
  assert.equal((await peekToken({ token, kind: 'user', purpose: 'reset' })).ok, false);
  assert.equal(
    await restoreToken({ token, consumedAt: consumed.doc.consumedAt, credentialVersion }),
    true
  );
  assert.equal((await peekToken({ token, kind: 'user', purpose: 'reset' })).ok, true);
});

test('L106 跨用途新签发全局撤销：旧 verify/reset 均留痕且不可用', async () => {
  const { issueToken, peekToken } = require(path.join(API_DIR, 'services', 'email-tokens'));
  const EmailToken = require(path.join(API_DIR, 'models', 'EmailToken'));
  const User = require(path.join(API_DIR, 'models', 'User'));
  const user = await User.create({
    name: 'Cross Purpose',
    email: `l106_cross_${Date.now()}@example.test`,
    password: PASSWORD,
    emailVerified: false,
  });

  const reset = await issueToken({ kind: 'user', targetId: user._id, purpose: 'reset', supersede: true });
  const verify = await issueToken({ kind: 'user', targetId: user._id, purpose: 'verify', supersede: true });

  assert.equal((await peekToken({ token: reset.token, kind: 'user', purpose: 'reset' })).reason, 'revoked');
  assert.equal((await peekToken({ token: verify.token, kind: 'user', purpose: 'verify' })).ok, true);

  const rows = await EmailToken.find({ targetId: user._id }).lean();
  const oldReset = rows.find((r) => r.tokenHash !== require('node:crypto').createHash('sha256').update(verify.token).digest('hex'));
  assert.ok(oldReset && oldReset.revokedAt, '跨用途签发必须显式撤销旧用途凭证');
  assert.ok(
    rows.every((r) => r.revokedAt || r.tokenHash === require('node:crypto').createHash('sha256').update(verify.token).digest('hex'))
  );
});

test('L106 客户端验证提交：正常成功、过时版本拒绝且不产生错误账号状态', async () => {
  const email = `l106_verify_${Date.now()}@example.test`;
  const data = await register(email);
  await clientFetch('/user/resendVerificationEmail', { method: 'POST', token: data.token });
  const [record] = (await outboxTokens(email, 'verify')).slice(-1);
  assert.ok(record, '应签发验证凭证');

  const ok = await clientFetch('/user/verifyEmail', { method: 'POST', body: { token: record } });
  assert.equal(ok.body.status, true, JSON.stringify(ok.body));
  const User = require(path.join(API_DIR, 'models', 'User'));
  const fresh = await User.findById(data.user._id).lean();
  assert.equal(fresh.emailVerified, true);

  // 模拟并发凭证推进：旧令牌立即失效，且验证请求不得改写新版本账号状态
  const staleEmail = `l106_stale_${Date.now()}@example.test`;
  const staleData = await register(staleEmail);
  await clientFetch('/user/resendVerificationEmail', { method: 'POST', token: staleData.token });
  const [staleRecord] = (await outboxTokens(staleEmail, 'verify')).slice(-1);
  const nextEmail = `l106_stale_next_${Date.now()}@example.test`;
  const bumped = await User.findOneAndUpdate(
    { _id: staleData.user._id },
    { $set: { email: nextEmail, emailVerified: false }, $inc: { credentialVersion: 1 } },
    { returnDocument: 'after' }
  );
  const beforeVersion = Number(bumped.credentialVersion);
  const staleAttempt = await clientFetch('/user/verifyEmail', { method: 'POST', body: { token: staleRecord } });
  assert.equal(staleAttempt.status, 400, '过时验证必须被拒绝');
  const after = await User.findById(staleData.user._id).lean();
  assert.equal(after.emailVerified, false, '过时验证不得写入邮箱验证状态');
  assert.equal(Number(after.credentialVersion), beforeVersion, '过时验证不得改变账号版本');
});

test('L106 客户端重置：封禁不消费且可恢复；版本推进后旧密码仍有效', async () => {
  const email = `l106_reset_${Date.now()}@example.test`;
  const data = await register(email);
  await clientFetch('/user/forgotPassword', { method: 'POST', body: { email } });
  const [token] = (await outboxTokens(email, 'reset')).slice(-1);

  const User = require(path.join(API_DIR, 'models', 'User'));
  await User.updateOne({ _id: data.user._id }, { $set: { isBlocked: true } });
  const blocked = await clientFetch('/user/resetPassword', {
    method: 'POST',
    body: { token, newPassword: 'BlockedPassw0rd!42' },
  });
  assert.equal(blocked.status, 403);
  await User.updateOne({ _id: data.user._id }, { $set: { isBlocked: false } });
  const recovered = await clientFetch('/user/resetPassword', {
    method: 'POST',
    body: { token, newPassword: 'RecoveredPassw0rd!42' },
  });
  assert.equal(recovered.status, 200, JSON.stringify(recovered.body));

  const staleEmail = `l106_race_${Date.now()}@example.test`;
  const staleData = await register(staleEmail);
  await clientFetch('/user/forgotPassword', { method: 'POST', body: { staleEmail } });
  const [staleToken] = (await outboxTokens(staleEmail, 'reset')).slice(-1);
  await User.updateOne(
    { _id: staleData.user._id },
    { $inc: { credentialVersion: 1, sessionVersion: 1 } }
  );
  const staleAttempt = await clientFetch('/user/resetPassword', {
    method: 'POST',
    body: { token: staleToken, newPassword: 'StalePassw0rd!42' },
  });
  assert.equal(staleAttempt.status, 400);
  const login = await clientFetch('/user/loginOrSignUp', {
    method: 'POST',
    body: { email: staleEmail, password: PASSWORD },
  });
  assert.equal(login.body.status, true, '版本推进后原密码必须仍然有效');
});

test('L106 后台改密：单次原子提交同步推进会话与凭证版本并撤销旧会话/旧凭证', async () => {
  const email = `l106_admin_pwd_${Date.now()}@example.test`;
  const admin = await createAdmin(email);
  const login = await adminFetch('/login', { method: 'POST', body: { email, password: PASSWORD } });
  assert.equal(login.body.status, true);

  await adminFetch('/forgotPassword', { method: 'POST', body: { email } });
  const [oldReset] = (await outboxTokens(email, 'reset')).slice(-1);
  const { peekToken } = require(path.join(API_DIR, 'services', 'email-tokens'));
  assert.equal((await peekToken({ token: oldReset, kind: 'admin', purpose: 'reset' })).ok, true);

  const before = await require(path.join(API_DIR, 'models', 'Admin')).findById(admin._id).lean();
  const changed = await adminFetch('/updatePassword', {
    method: 'PUT',
    token: login.body.token,
    body: { oldPass: PASSWORD, newPass: 'RotatedAdmin!42', confirmPass: 'RotatedAdmin!42' },
  });
  assert.equal(changed.body.status, true, JSON.stringify(changed.body));
  const fresh = await require(path.join(API_DIR, 'models', 'Admin')).findById(admin._id).lean();
  assert.equal(Number(fresh.sessionVersion), Number(before.sessionVersion) + 1, '会话版本必须恰好推进一次');
  assert.equal(Number(fresh.credentialVersion), Number(before.credentialVersion) + 1, '凭证版本必须恰好推进一次');
  assert.equal(
    (await peekToken({ token: oldReset, kind: 'admin', purpose: 'reset' })).ok,
    false,
    '改密后旧一次性凭证必须失效'
  );

  const oldSession = await adminFetch('/getProfile', { token: login.body.token });
  assert.notEqual(oldSession.body.status, true, '改密后旧会话必须失效');
  const relogin = await adminFetch('/login', {
    method: 'POST',
    body: { email, password: 'RotatedAdmin!42' },
  });
  assert.equal(relogin.body.status, true);

  // 错误当前口令不得推进任何版本
  const wrongOld = await adminFetch('/updatePassword', {
    method: 'PUT',
    token: relogin.body.token,
    body: { oldPass: 'WrongOld!42', newPass: 'ShouldNotApply!42', confirmPass: 'ShouldNotApply!42' },
  });
  assert.equal(wrongOld.body.status, false);
  const unchanged = await require(path.join(API_DIR, 'models', 'Admin')).findById(admin._id).lean();
  assert.equal(Number(unchanged.sessionVersion), Number(fresh.sessionVersion));
  assert.equal(Number(unchanged.credentialVersion), Number(fresh.credentialVersion));
});

test('L106 后台改密账号停用：拒绝提交且不改写口令/版本', async () => {
  const email = `l106_admin_off_${Date.now()}@example.test`;
  const admin = await createAdmin(email);
  const login = await adminFetch('/login', { method: 'POST', body: { email, password: PASSWORD } });
  const Admin = require(path.join(API_DIR, 'models', 'Admin'));
  await Admin.updateOne({ _id: admin._id }, { $set: { isActive: false } });
  const before = await Admin.findById(admin._id).lean();
  const attempt = await adminFetch('/updatePassword', {
    method: 'PUT',
    token: login.body.token,
    body: { oldPass: PASSWORD, newPass: 'DisabledLoss!42', confirmPass: 'DisabledLoss!42' },
  });
  assert.equal(attempt.body.status, false, '停用账号不得提交改密');
  const fresh = await Admin.findById(admin._id).lean();
  assert.equal(Number(fresh.sessionVersion), Number(before.sessionVersion));
  assert.equal(Number(fresh.credentialVersion), Number(before.credentialVersion));
});

test('L106 后台改邮箱：版本与跨用途凭证一并收口，历史账号默认版本可用', async () => {
  const email = `l106_admin_mail_${Date.now()}@example.test`;
  const admin = await createAdmin(email); // 历史默认：credentialVersion/sessionVersion 为 0
  const login = await adminFetch('/login', { method: 'POST', body: { email, password: PASSWORD } });
  await adminFetch('/forgotPassword', { method: 'POST', body: { email } });
  const [oldToken] = (await outboxTokens(email, 'reset')).slice(-1);

  const nextEmail = `l106_admin_mail_next_${Date.now()}@example.test`;
  const profile = await adminFetch('/updateProfile', {
    method: 'PUT',
    token: login.body.token,
    body: { name: 'Renamed L106', email: nextEmail },
  });
  assert.equal(profile.body.status, true, JSON.stringify(profile.body));
  const Admin = require(path.join(API_DIR, 'models', 'Admin'));
  const fresh = await Admin.findById(admin._id).lean();
  assert.equal(fresh.email, nextEmail);
  assert.equal(Number(fresh.credentialVersion) >= 2, true, '签发与改邮箱各自推进版本');
  const { peekToken } = require(path.join(API_DIR, 'services', 'email-tokens'));
  assert.equal((await peekToken({ token: oldToken, kind: 'admin', purpose: 'reset' })).ok, false);
});

test('L106 响应脱敏：提交失败只回稳定文案，不回显内部错误或口令', async () => {
  const res = await clientFetch('/user/resetPassword', {
    method: 'POST',
    body: { token: 'not-a-real-token', newPassword: 'WhateverPass!42' },
  });
  assert.equal(res.body.status, false);
  assert.doesNotMatch(JSON.stringify(res.body), /ECONNREFUSED|MongoServerError|stack/i);
  assert.ok(!PUBLIC_COMMIT_ERROR.includes('undefined'));
});
