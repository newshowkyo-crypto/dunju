'use strict';

/**
 * L92 邮件凭证并发与生命周期契约（隔离库 lumedrama_test_l92_email_lifecycle、端口 18192）。
 *
 * 覆盖：
 *   - 并发签发只有账号当前 credentialVersion 的凭证有效；
 *   - 节流桶单文档原子计数、过期桶重建、TTL 索引存在；
 *   - restoreToken 按「同次 consumedAt + credentialVersion」精确回滚且不覆盖后续撤销；
 *   - 改邮箱/改密后旧凭证失效，后台资料只按会话主体更新；
 *   - bcrypt 72 字节输入上限与存量超长口令登录兼容；
 *   - 封禁不消费验证令牌（解除后可继续），删除账号后重置返回稳定错误而非 500。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const mongoose = require('mongoose');

const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');

const API_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.L92_API_PORT || 18192);
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l92_email_lifecycle');
const CLIENT_KEY = 'l92-client-key-0123456789';
const ADMIN_KEY = 'l92-admin-key-0123456789';
const JWT_SECRET = 'l92-integration-secret-0123456789';
const PASSWORD = 'Lifecycle!80';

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

function outboxResetTokens(email) {
  const EmailOutbox = require(path.join(API_DIR, 'models', 'EmailOutbox'));
  return EmailOutbox.find({ to: email, purpose: 'reset' }).sort({ createdAt: 1 }).lean()
    .then((rows) => rows.map((row) => (String(row.text).match(/token=([^&\s]+)/) || [])[1] || ''));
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
      MEDIA_CREDENTIAL_SECRET: 'l92-media-secret-0123456789',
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
    body: { name: 'Lifecycle User', email, password },
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.status, true, JSON.stringify(res.body));
  return res.body.data;
}

test('L92 并发签发收敛：仅账号当前 credentialVersion 的凭证有效', async () => {
  const { issueToken, peekToken } = require(path.join(API_DIR, 'services', 'email-tokens'));
  const User = require(path.join(API_DIR, 'models', 'User'));
  const user = await User.create({
    name: 'Concurrent Issuer',
    email: `l92_issue_${Date.now()}@example.test`,
    password: PASSWORD,
    emailVerified: true,
  });

  const issued = await Promise.all(
    Array.from({ length: 6 }, () =>
      issueToken({ kind: 'user', targetId: user._id, purpose: 'reset', supersede: true })
    )
  );
  const fresh = await User.findById(user._id).lean();
  const current = Number(fresh.credentialVersion);

  const verdicts = await Promise.all(
    issued.map(({ token }) => peekToken({ token, kind: 'user', purpose: 'reset' }))
  );
  const usable = verdicts.filter((v) => v.ok);
  assert.equal(usable.length, 1, '并发签发后只能有一个凭证可用');
  assert.equal(Number(usable[0].doc.credentialVersion), current, '可用凭证必须绑定账号当前版本');
  assert.ok(
    verdicts.filter((v) => !v.ok).every((v) => v.reason === 'superseded' || v.reason === 'revoked'),
    '其余凭证必须因版本落后被拒'
  );

  // 可用凭证必须能真正完成消费（不是仅预览通过）
  const { consumeToken } = require(path.join(API_DIR, 'services', 'email-tokens'));
  let winnerToken = '';
  for (const item of issued) {
    const peek = await peekToken({ token: item.token, kind: 'user', purpose: 'reset' });
    if (peek.ok && String(peek.doc._id) === String(usable[0].doc._id)) {
      winnerToken = item.token;
      break;
    }
  }
  assert.ok(winnerToken, '应能定位到可用明文令牌');
  const consumed = await consumeToken({ token: winnerToken, kind: 'user', purpose: 'reset' });
  assert.equal(consumed.ok, true, '可用凭证必须可消费');
});

test('L92 双连发找回只最新链接可重置，旧会话撤销', async () => {
  const email = `l92_double_${Date.now()}@example.test`;
  const data = await register(email);
  await clientFetch('/user/forgotPassword', { method: 'POST', body: { email } });
  await clientFetch('/user/forgotPassword', { method: 'POST', body: { email } });
  const tokens = await outboxResetTokens(email);
  assert.equal(tokens.length, 2, '两次请求应各签发一封测试邮件');
  const [older, newest] = tokens;

  const oldAttempt = await clientFetch('/user/resetPassword', {
    method: 'POST',
    body: { token: older, newPassword: 'StalePassw0rd!42' },
  });
  assert.equal(oldAttempt.status, 400, '旧链接必须被版本判定拒绝');

  const okAttempt = await clientFetch('/user/resetPassword', {
    method: 'POST',
    body: { token: newest, newPassword: 'FreshPassw0rd!42' },
  });
  assert.equal(okAttempt.status, 200, JSON.stringify(okAttempt.body));

  const oldSession = await clientFetch('/user/fetchProfile', { token: data.token });
  assert.notEqual(oldSession.status, 200, '重置后旧会话必须失效');
  const relogin = await clientFetch('/user/loginOrSignUp', {
    method: 'POST',
    body: { email, password: 'FreshPassw0rd!42' },
  });
  assert.equal(relogin.body.status, true, '新密码必须可登录');
});

test('L92 节流桶原子计数、过期桶重建且 TTL 索引就位', async () => {
  const { rateLimitHit } = require(path.join(API_DIR, 'lib', 'throttle'));
  const EmailToken = require(path.join(API_DIR, 'models', 'EmailToken'));
  const RateLimitEntry = require(path.join(API_DIR, 'models', 'RateLimitEntry'));

  // 先验证 schema 声明并同步索引：新库唯一索引未就绪时并发 upsert 可能建出重复桶，
  // 这一步同时就是已有库的启用步骤（幂等）。
  const declaredTtl = (schema) => schema.indexes().some(
    ([key, options]) => key && key.expiresAt === 1 && Number(options && options.expireAfterSeconds) === 0
  );
  assert.equal(declaredTtl(EmailToken.schema), true, 'EmailToken schema 必须声明 expiresAt TTL 索引');
  assert.equal(declaredTtl(RateLimitEntry.schema), true, 'RateLimitEntry schema 必须声明 expiresAt TTL 索引');
  await EmailToken.syncIndexes();
  await RateLimitEntry.syncIndexes();

  const key = `l92:race:${Date.now()}`;
  const results = await Promise.all(
    Array.from({ length: 10 }, () => rateLimitHit({ key, limit: 5, windowMs: 600000 }))
  );
  const counts = results.map((r) => r.count).sort((a, b) => a - b);
  assert.deepEqual(counts, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], '并发计数必须恰为实际次数');
  assert.equal(results.filter((r) => r.allowed).length, 5, '仅前 5 次放行');

  const rollingKey = `l92:rolling:${Date.now()}`;
  assert.equal((await rateLimitHit({ key: rollingKey, limit: 2, windowMs: 80 })).allowed, true);
  assert.equal((await rateLimitHit({ key: rollingKey, limit: 2, windowMs: 80 })).allowed, true);
  assert.equal((await rateLimitHit({ key: rollingKey, limit: 2, windowMs: 80 })).allowed, false);
  await new Promise((r) => setTimeout(r, 140));
  const rebuilt = await rateLimitHit({ key: rollingKey, limit: 2, windowMs: 80 });
  assert.equal(rebuilt.allowed, true, '过期桶必须重建');
  assert.equal(rebuilt.count, 1, '新窗口从 1 开始计数');

  const emailIndexes = await EmailToken.collection.indexes();
  const rateIndexes = await RateLimitEntry.collection.indexes();
  const hasTtl = (indexes) => indexes.some(
    (idx) => idx.key && idx.key.expiresAt === 1 && Number(idx.expireAfterSeconds) === 0
  );
  assert.equal(hasTtl(emailIndexes), true, 'EmailToken 必须有 expiresAt TTL 索引');
  assert.equal(hasTtl(rateIndexes), true, 'RateLimitEntry 必须有 expiresAt TTL 索引');
});

test('L92 恢复按同次操作标识精确回滚，不覆盖后续撤销', async () => {
  const {
    issueToken,
    consumeToken,
    restoreToken,
    revokeTokens,
    peekToken,
  } = require(path.join(API_DIR, 'services', 'email-tokens'));
  const User = require(path.join(API_DIR, 'models', 'User'));
  const user = await User.create({
    name: 'Restore Subject',
    email: `l92_restore_${Date.now()}@example.test`,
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
  assert.equal(
    await restoreToken({ token, consumedAt: consumed.doc.consumedAt, credentialVersion }),
    true,
    '本次消费必须可按同次标识恢复'
  );
  assert.equal((await peekToken({ token, kind: 'user', purpose: 'reset' })).ok, true);

  await revokeTokens({ targetId: user._id, kind: 'user', purpose: 'reset' });
  assert.equal(
    await restoreToken({ token, consumedAt: consumed.doc.consumedAt, credentialVersion }),
    false,
    '已撤销记录不得被恢复操作复活'
  );
  assert.equal(
    (await peekToken({ token, kind: 'user', purpose: 'reset' })).reason,
    'revoked'
  );
  assert.equal(
    await restoreToken({ token, consumedAt: consumed.doc.consumedAt, credentialVersion: Number(credentialVersion) + 99 }),
    false,
    '版本不符的恢复必须失败'
  );
});

test('L92 后台改邮箱后旧凭证失效且资料按会话主体更新', async () => {
  const Admin = require(path.join(API_DIR, 'models', 'Admin'));
  const { peekToken } = require(path.join(API_DIR, 'services', 'email-tokens'));
  const email = `l92_admin_${Date.now()}@example.test`;
  const admin = await Admin.create({ name: 'L92 Admin', email, password: PASSWORD });
  const login = await adminFetch('/login', { method: 'POST', body: { email, password: PASSWORD } });
  assert.equal(login.body.status, true);

  await adminFetch('/forgotPassword', { method: 'POST', body: { email } });
  const [oldToken] = (await outboxResetTokens(email)).slice(-1);
  assert.ok(oldToken, '应签发后台 reset 令牌');

  const nextEmail = `l92_admin_next_${Date.now()}@example.test`;
  const profile = await adminFetch('/updateProfile', {
    method: 'PUT',
    token: login.body.token,
    body: { name: 'Renamed Admin', email: nextEmail, adminId: new mongoose.Types.ObjectId().toString() },
  });
  assert.equal(profile.body.status, true, JSON.stringify(profile.body));
  assert.equal(profile.body.data.email, nextEmail);
  assert.equal(profile.body.data.name, 'Renamed Admin', 'adminId 参数不得改变目标主体');

  const fresh = await Admin.findById(admin._id).lean();
  assert.equal(fresh.email, nextEmail);
  assert.ok(Number(fresh.credentialVersion) >= 2, '签发与改邮箱各自自增，版本必须推进');
  assert.equal((await peekToken({ token: oldToken, kind: 'admin', purpose: 'reset' })).ok, false);

  const oldAttempt = await adminFetch('/resetPassword', {
    method: 'POST',
    body: { token: oldToken, newPassword: 'StaleAdminPass!42' },
  });
  assert.equal(oldAttempt.status, 400, '改邮箱后旧令牌必须拒绝');

  const newLogin = await adminFetch('/login', { method: 'POST', body: { email: nextEmail, password: PASSWORD } });
  assert.equal(newLogin.body.status, true);
  await adminFetch('/forgotPassword', { method: 'POST', body: { email: nextEmail } });
  const [newToken] = (await outboxResetTokens(nextEmail)).slice(-1);
  const reset = await adminFetch('/resetPassword', {
    method: 'POST',
    body: { token: newToken, newPassword: 'RenewedAdminPass!42' },
  });
  assert.equal(reset.body.status, true, JSON.stringify(reset.body));
  assert.notEqual(newLogin.body.token, '');
  const oldSession = await adminFetch('/getProfile', { token: newLogin.body.token });
  assert.notEqual(oldSession.body.status, true, '重置后旧后台会话必须失效');
});

test('L92 后台改密需当前口令：资料入口拒收，旧会话随改密撤销', async () => {
  const Admin = require(path.join(API_DIR, 'models', 'Admin'));
  const email = `l92_pwd_${Date.now()}@example.test`;
  await Admin.create({ name: 'L92 Pwd Admin', email, password: PASSWORD });
  const login = await adminFetch('/login', { method: 'POST', body: { email, password: PASSWORD } });
  assert.equal(login.body.status, true);

  const viaProfile = await adminFetch('/updateProfile', {
    method: 'PUT',
    token: login.body.token,
    body: { data: { newPassword: 'HackedPassw0rd!42', confirmPassword: 'HackedPassw0rd!42' } },
  });
  assert.equal(viaProfile.body.status, false, '资料入口不得接受仅新口令');
  assert.match(String(viaProfile.body.message), /修改密码入口/);

  const wrongOld = await adminFetch('/updatePassword', {
    method: 'PUT',
    token: login.body.token,
    body: { oldPass: 'WrongOldPass!42', newPass: 'GoodNewPassw0rd!42', confirmPass: 'GoodNewPassw0rd!42' },
  });
  assert.equal(wrongOld.body.status, false, '当前口令错误必须拒绝');

  const changed = await adminFetch('/updatePassword', {
    method: 'PUT',
    token: login.body.token,
    body: { oldPass: PASSWORD, newPass: 'GoodNewPassw0rd!42', confirmPass: 'GoodNewPassw0rd!42' },
  });
  assert.equal(changed.body.status, true, JSON.stringify(changed.body));
  const oldSession = await adminFetch('/getProfile', { token: login.body.token });
  assert.notEqual(oldSession.body.status, true, '改密后旧会话必须失效');
  const relogin = await adminFetch('/login', {
    method: 'POST',
    body: { email, password: 'GoodNewPassw0rd!42' },
  });
  assert.equal(relogin.body.status, true);
});

test('L92 新口令 72 字节上限；存量超长口令仍可登录', async () => {
  const tooLong = `A${'a'.repeat(72)}`; // 73 字节
  const rejected = await clientFetch('/user/loginOrSignUp', {
    method: 'POST',
    body: { name: 'Too Long', email: `l92_long_${Date.now()}@example.test`, password: tooLong },
  });
  assert.equal(rejected.status, 400, '超过 72 字节的新口令必须拒绝');
  assert.equal(rejected.body.status, false);

  const edge = `B${'b'.repeat(70)}1`; // 72 字节
  const accepted = await register(`l92_edge_${Date.now()}@example.test`, edge);
  assert.ok(accepted.token, '恰好 72 字节必须放行');

  // 存量数据可能在策略上线前写入超长口令：登录比较不受字节上限约束
  const User = require(path.join(API_DIR, 'models', 'User'));
  const legacyPassword = `C${'c'.repeat(80)}9`; // 81 字节
  const legacyEmail = `l92_legacy_${Date.now()}@example.test`;
  await User.create({ name: 'Legacy User', email: legacyEmail, password: legacyPassword });
  const legacyLogin = await clientFetch('/user/loginOrSignUp', {
    method: 'POST',
    body: { email: legacyEmail, password: legacyPassword },
  });
  assert.equal(legacyLogin.body.status, true, '存量超长口令必须仍能登录');
});

test('L92 封禁不消费验证令牌；删除账号后重置返回稳定错误', async () => {
  const email = `l92_block_${Date.now()}@example.test`;
  const data = await register(email);
  const req = await clientFetch('/user/resendVerificationEmail', { method: 'POST', token: data.token });
  assert.equal(req.body.status, true);
  const outbox = require(path.join(API_DIR, 'models', 'EmailOutbox'));
  const record = await outbox.findOne({ to: email, purpose: 'verify' }).sort({ createdAt: -1 }).lean();
  const match = /token=([A-Za-z0-9_-]+)/.exec(String(record.text || ''));
  assert.ok(match, '缺少验证链接');

  const User = require(path.join(API_DIR, 'models', 'User'));
  await User.updateOne({ _id: data.user._id }, { $set: { isBlocked: true } });
  const blocked = await clientFetch('/user/verifyEmail', {
    method: 'POST',
    token: data.token,
    body: { token: match[1] },
  });
  assert.equal(blocked.status, 403, '封禁账号验证必须拒绝');

  await User.updateOne({ _id: data.user._id }, { $set: { isBlocked: false } });
  const recovered = await clientFetch('/user/verifyEmail', {
    method: 'POST',
    token: data.token,
    body: { token: match[1] },
  });
  assert.equal(recovered.status, 200, '解除封禁后同一令牌必须仍可消费');
  const profile = await clientFetch('/user/fetchProfile', { token: data.token });
  assert.equal(profile.body.data.emailVerified, true);

  const delEmail = `l92_del_${Date.now()}@example.test`;
  const delData = await register(delEmail);
  await clientFetch('/user/forgotPassword', { method: 'POST', body: { email: delEmail } });
  const [delToken] = (await outboxResetTokens(delEmail)).slice(-1);
  const deletion = await clientFetch('/user/deleteUserAccount', {
    method: 'DELETE',
    token: delData.token,
    body: { confirm: true },
  });
  assert.equal(deletion.body.status, true, JSON.stringify(deletion.body));
  const afterDelete = await clientFetch('/user/resetPassword', {
    method: 'POST',
    body: { token: delToken, newPassword: 'AfterDeletePass!42' },
  });
  assert.equal(afterDelete.body.status, false, '账号删除后必须返回稳定业务失败');
  assert.ok(afterDelete.status < 500, '不得返回 5xx 错误状态');
});
