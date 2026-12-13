'use strict';

/**
 * L93 邮件隔离开关、公开找回合同与 outbox 处置。
 *
 * 覆盖：
 *   - 明文链接测试适配器只在批准的非生产隔离条件下生效，生产启动拒绝开启；
 *   - 客户端/后台找回公开回包统一且不含投递/节流差异；
 *   - outbox 收件人最小化（toHash/toMasked，非隔离环境不落原始邮箱）；
 *   - 节流桶标识不含原始邮箱；
 *   - EmailOutbox TTL 索引与历史 outbox 清理脚本（预览/执行）。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const mongoose = require('mongoose');

const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');

const API_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.L93_API_PORT || 18193);
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l93_mail_isolation');
const CLIENT_KEY = 'l93-client-key-0123456789';
const ADMIN_KEY = 'l93-admin-key-0123456789';
const JWT_SECRET = 'l93-integration-secret-0123456789';
const PASSWORD = 'Isolation!80';

let child = null;

function privacyHash(value, secret = JWT_SECRET) {
  return crypto.createHmac('sha256', secret).update(String(value)).digest('hex');
}

async function clientFetch(route, { method = 'POST', token = '', body } = {}) {
  const res = await fetch(`${BASE}/api/client${route}`, {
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

async function adminFetch(route, { method = 'POST', token = '', body } = {}) {
  const res = await fetch(`${BASE}/api/admin/admin${route}`, {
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

function runScript(args, env = {}) {
  return new Promise((resolve) => {
    const proc = spawn(process.execPath, [path.join(API_DIR, 'scripts', 'prune-email-outbox.cjs'), ...args], {
      cwd: API_DIR,
      // 必须显式带上本次运行的隔离库（带运行后缀），否则脚本会落到基础库。
      env: { ...process.env, MONGO_URI, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => { stdout += d.toString(); });
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('close', (code) => resolve({ code, stdout, stderr }));
  });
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
      MEDIA_CREDENTIAL_SECRET: 'l93-media-secret-0123456789',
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

test('L93 隔离适配器仅批准的非生产、非公开部署条件生效', async () => {
  const { isInboxIsolationEnabled } = require(path.join(API_DIR, 'lib', 'mailer'));
  // 生产身份：即使显式开关也不得启用
  assert.equal(isInboxIsolationEnabled({ NODE_ENV: 'production', MAIL_INBOX_ISOLATION: '1' }), false);
  // 公开部署身份：NODE_ENV=test 或误设开关均失败关闭
  assert.equal(
    isInboxIsolationEnabled({ APP_DEPLOYMENT: 'public', NODE_ENV: 'test', MAIL_INBOX_ISOLATION: '1' }),
    false,
    '公开预发布错配必须拒绝'
  );
  assert.equal(
    isInboxIsolationEnabled({ APP_DEPLOYMENT: 'public-staging', NODE_ENV: 'development', MAIL_INBOX_ISOLATION: '1' }),
    false
  );
  // 批准的本地隔离 harness
  assert.equal(isInboxIsolationEnabled({ NODE_ENV: 'test' }), true, '本地测试默认隔离');
  assert.equal(isInboxIsolationEnabled({ NODE_ENV: 'test', MAIL_INBOX_ISOLATION: '0' }), false, '显式关闭优先');
  assert.equal(isInboxIsolationEnabled({ NODE_ENV: 'development' }), false);
  assert.equal(
    isInboxIsolationEnabled({ APP_DEPLOYMENT: 'local', NODE_ENV: 'development', MAIL_INBOX_ISOLATION: '1' }),
    true,
    '本地开发显式批准可用'
  );
});

test('L93 生产启动检查拒绝开启明文测试收件箱', async () => {
  const { validate } = require(path.join(API_DIR, 'config', 'env'));
  const base = {
    MONGO_URI: 'mongodb://127.0.0.1:27017/lumedrama_prod',
    JWT_SECRET: 'unit-prod-secret-0123456789',
    CLIENT_KEY: 'unit-client-key',
    ADMIN_KEY: 'unit-admin-key-0123456789',
    CREDENTIAL_MASTER_KEY: 'unit-credential-master-0123456789abcdef',
    UPLOAD_BASE: 'https://cdn.example.com',
    APP_DEPLOYMENT: 'public',
  };
  const rejected = validate({ ...base, NODE_ENV: 'production', MAIL_INBOX_ISOLATION: '1' });
  const badProfile = validate({ ...base, NODE_ENV: 'production', APP_DEPLOYMENT: 'publik' });
  assert.equal(badProfile.ok, false, '未知部署身份必须拒绝');
  assert.ok(badProfile.errors.some((item) => item.includes('APP_DEPLOYMENT')));
  assert.equal(rejected.ok, false);
  assert.ok(rejected.errors.some((item) => item.includes('MAIL_INBOX_ISOLATION')));
  assert.equal(
    validate({
      ...base,
      NODE_ENV: 'production',
      MAIL_INBOX_ISOLATION: '0',
      FRONTEND_URL: 'https://app.example.com',
      ADMIN_URL: 'https://admin.example.com',
    }).ok,
    true,
    '生产允许显式关闭'
  );
  assert.equal(
    validate({
      ...base,
      APP_DEPLOYMENT: 'local',
      NODE_ENV: 'test',
      MAIL_INBOX_ISOLATION: '1',
      FRONTEND_URL: 'http://127.0.0.1:82',
      ADMIN_URL: 'http://127.0.0.1:83',
    }).ok,
    true,
    '本地隔离测试允许显式开启'
  );
});

test('L93 非隔离环境 outbox 最小化且链接脱敏；隔离测试仍可取回合成邮件', async () => {
  const { sendEmail, isInboxIsolationEnabled } = require(path.join(API_DIR, 'lib', 'mailer'));
  const EmailOutbox = require(path.join(API_DIR, 'models', 'EmailOutbox'));
  const prevNodeEnv = process.env.NODE_ENV;
  const prevIsolation = process.env.MAIL_INBOX_ISOLATION;
  const prevJwtSecret = process.env.JWT_SECRET;
  const prevDeployment = process.env.APP_DEPLOYMENT;
  const prevFrontend = process.env.FRONTEND_URL;
  const prevAdmin = process.env.ADMIN_URL;
  const link = 'https://h5.example/reset-password?token=SECRET-L93';
  try {
    // V93-A：直接调用邮件模块时必须自带固定合成密钥，不能依赖继承配置或 API 子进程。
    process.env.JWT_SECRET = JWT_SECRET;
    delete process.env.APP_DEPLOYMENT;
    // L94：显式提供与链接一致的站点源；缺失时邮件模块失败关闭。
    process.env.FRONTEND_URL = 'https://h5.example';
    process.env.ADMIN_URL = 'https://admin.example.com';
    process.env.NODE_ENV = 'production';
    process.env.MAIL_INBOX_ISOLATION = '1';
    assert.equal(isInboxIsolationEnabled(), false, '生产即使显式开启也不得视为隔离');
    await sendEmail({ to: 'ops@example.test', subject: 's', purpose: 'reset', link });
    const prod = await EmailOutbox.findOne({ toHash: privacyHash('ops@example.test') }).lean();
    assert.ok(prod, '非隔离也应落库供运营核查');
    assert.equal(prod.to, '', '非隔离环境不得保存原始收件邮箱');
    assert.ok(!JSON.stringify(prod).includes('SECRET-L93'), '非隔离正文必须脱敏');
    assert.ok(/^[^@]+@[^@]+$/.test(prod.toMasked.replace(/\*/g, '')) === false, '掩码不得还原为可投递地址');
    assert.ok(prod.toMasked.includes('*'));
    assert.equal(prod.delivered, false);

    await sendEmail({ to: 'ops@example.test', subject: 's2', purpose: 'reset', link });
    const again = await EmailOutbox.findOne({ to: '', toHash: privacyHash('ops@example.test'), subject: 's2' }).lean();
    assert.ok(again, '同一收件人哈希必须稳定可关联');

    process.env.NODE_ENV = 'test';
    delete process.env.MAIL_INBOX_ISOLATION;
    await sendEmail({ to: 'iso@example.test', subject: 'iso', purpose: 'verify', link });
    const iso = await EmailOutbox.findOne({ to: 'iso@example.test', subject: 'iso' }).lean();
    assert.ok(JSON.stringify(iso).includes('SECRET-L93'), '批准的隔离测试必须可取回明文链接');
  } finally {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevIsolation === undefined) delete process.env.MAIL_INBOX_ISOLATION;
    else process.env.MAIL_INBOX_ISOLATION = prevIsolation;
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
    if (prevDeployment === undefined) delete process.env.APP_DEPLOYMENT;
    else process.env.APP_DEPLOYMENT = prevDeployment;
    if (prevFrontend === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = prevFrontend;
    if (prevAdmin === undefined) delete process.env.ADMIN_URL;
    else process.env.ADMIN_URL = prevAdmin;
  }
});

test('L93 公开找回回包统一：已知/未知/非法/节流均同合同且无投递细节', async () => {
  const { NEUTRAL_FORGOT_MESSAGE } = require(path.join(API_DIR, 'lib', 'public-responses'));
  const email = `l93_known_${Date.now()}@example.test`;
  const reg = await clientFetch('/user/loginOrSignUp', {
    method: 'POST',
    body: { name: 'L93 User', email, password: PASSWORD },
  });
  assert.equal(reg.body.status, true);

  const known = await clientFetch('/user/forgotPassword', { body: { email } });
  const unknown = await clientFetch('/user/forgotPassword', {
    body: { email: `l93_unknown_${Date.now()}@example.test` },
  });
  const invalid = await clientFetch('/user/forgotPassword', { body: { email: 'not-an-email' } });

  const expected = { status: true, message: NEUTRAL_FORGOT_MESSAGE };
  for (const res of [known, unknown, invalid]) {
    assert.deepEqual(res.body, expected, '公开回包不得含投递/节流差异');
    assert.equal('delivered' in res.body, false);
    assert.equal('throttled' in res.body, false);
  }

  // 同一未知邮箱连续请求超过默认窗口上限后仍与首次完全一致
  const throttleEmail = `l93_throttle_${Date.now()}@example.test`;
  const first = await clientFetch('/user/forgotPassword', { body: { email: throttleEmail } });
  let last = first;
  for (let i = 0; i < 8; i += 1) {
    last = await clientFetch('/user/forgotPassword', { body: { email: throttleEmail } });
  }
  assert.deepEqual(last.body, expected, '节流状态不得改变公开合同');

  const Admin = require(path.join(API_DIR, 'models', 'Admin'));
  const adminEmail = `l93_admin_${Date.now()}@example.test`;
  await Admin.create({ name: 'L93 Admin', email: adminEmail, password: PASSWORD });
  const adminKnown = await adminFetch('/forgotPassword', { body: { email: adminEmail } });
  const adminUnknown = await adminFetch('/forgotPassword', {
    body: { email: `l93_admin_unknown_${Date.now()}@example.test` },
  });
  assert.deepEqual(adminKnown.body, expected, '后台与前台同一公开合同');
  assert.deepEqual(adminUnknown.body, expected);

  // 封禁用户与停用后台账号同样不得产生投递或响应差异
  const User = require(path.join(API_DIR, 'models', 'User'));
  const blockedEmail = `l93_blocked_${Date.now()}@example.test`;
  await User.create({ name: 'L93 Blocked', email: blockedEmail, password: PASSWORD, isBlocked: true });
  const blocked = await clientFetch('/user/forgotPassword', { body: { email: blockedEmail } });
  assert.deepEqual(blocked.body, expected, '封禁账号公开合同一致');

  const disabledAdminEmail = `l93_admin_disabled_${Date.now()}@example.test`;
  await Admin.create({
    name: 'L93 Disabled Admin',
    email: disabledAdminEmail,
    password: PASSWORD,
    isActive: false,
  });
  const disabledAdmin = await adminFetch('/forgotPassword', { body: { email: disabledAdminEmail } });
  assert.deepEqual(disabledAdmin.body, expected, '停用后台账号公开合同一致');

  // 节流桶按哈希最小化，不泄露原始邮箱；目标邮箱的桶必须存在且键值精确匹配
  const RateLimitEntry = require(path.join(API_DIR, 'models', 'RateLimitEntry'));
  const buckets = await RateLimitEntry.find({ bucket: /^client:forgot:/ }).lean();
  assert.ok(buckets.length >= 1);
  for (const row of buckets) {
    assert.doesNotMatch(row.bucket, /@/, '节流桶不得包含原始邮箱');
  }
  const expectedBucket = `client:forgot:${privacyHash(throttleEmail)}`;
  assert.ok(
    buckets.some((row) => row.bucket === expectedBucket),
    `节流目标桶应为哈希键（期望 ${expectedBucket}）`
  );
});

test('L93 EmailOutbox 具备 TTL 索引并被索引启用脚本覆盖', async () => {
  const EmailOutbox = require(path.join(API_DIR, 'models', 'EmailOutbox'));
  const declared = EmailOutbox.schema.indexes().some(
    ([key, options]) => key && key.createdAt === 1 && Number(options && options.expireAfterSeconds) > 0
  );
  assert.equal(declared, true, 'outbox 必须声明 createdAt TTL 索引');
  await EmailOutbox.syncIndexes();
  const indexes = await EmailOutbox.collection.indexes();
  assert.ok(
    indexes.some((idx) => idx.key && idx.key.createdAt === 1 && Number(idx.expireAfterSeconds) > 0),
    'outbox 必须存在 createdAt TTL 索引'
  );
});

test('L93 历史 outbox 清理支持预览与执行，生产未授权停止', async () => {
  const EmailOutbox = require(path.join(API_DIR, 'models', 'EmailOutbox'));
  const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
  await EmailOutbox.create({
    to: '',
    toHash: privacyHash('old@example.test'),
    toMasked: 'o***@example.test',
    subject: 'historical',
    text: 'redacted',
    purpose: 'reset',
    createdAt: old,
  });
  await EmailOutbox.create({
    to: 'fresh@example.test',
    toHash: privacyHash('fresh@example.test'),
    toMasked: 'f***@example.test',
    subject: 'fresh',
    text: 'x',
    purpose: 'reset',
  });

  const dry = await runScript(['--older-than-days', '30', '--dry-run']);
  assert.equal(dry.code, 0, dry.stderr);
  const dryPlan = JSON.parse(dry.stdout);
  assert.equal(dryPlan.mode, 'dry-run');
  assert.equal(dryPlan.matched.aged, 1);
  assert.equal(dryPlan.deleted.aged, 0);
  assert.equal(await EmailOutbox.countDocuments({ subject: 'historical' }), 1, '预览不得删除');

  const applied = await runScript(['--older-than-days', '30', '--apply']);
  assert.equal(applied.code, 0, applied.stderr);
  const applyPlan = JSON.parse(applied.stdout);
  assert.equal(applyPlan.mode, 'apply');
  assert.equal(applyPlan.matched.aged, 1);
  assert.equal(applyPlan.deleted.aged, 1);
  assert.equal(await EmailOutbox.countDocuments({ subject: 'historical' }), 0);
  assert.equal(await EmailOutbox.countDocuments({ subject: 'fresh' }), 1);

  const prodGuard = await runScript(['--older-than-days', '30', '--apply'], {
    NODE_ENV: 'production',
    MONGO_URI,
  });
  assert.equal(prodGuard.code, 78, '生产未显式授权必须停止');
});

test('L93 outbox 落库失败按受控阶段记录且如实未投递', async () => {
  const { sendEmail } = require(path.join(API_DIR, 'lib', 'mailer'));
  const EmailOutbox = require(path.join(API_DIR, 'models', 'EmailOutbox'));
  const { logger } = require(path.join(API_DIR, 'lib', 'logger'));

  const prevJwtSecret = process.env.JWT_SECRET;
  const prevNodeEnv = process.env.NODE_ENV;
  const prevFrontend = process.env.FRONTEND_URL;
  const prevAdmin = process.env.ADMIN_URL;
  const realCreate = EmailOutbox.create;
  const realWarn = logger.warn;
  const realError = logger.error;
  const records = [];
  logger.warn = (event, message, fields) => records.push({ level: 'warn', event, message, fields });
  logger.error = (event, message, fields) => records.push({ level: 'error', event, message, fields });

  try {
    process.env.JWT_SECRET = JWT_SECRET;
    process.env.NODE_ENV = 'production';
    // L94：直调邮件模块时显式提供与链接一致的站点源。
    process.env.FRONTEND_URL = 'https://h5.example';
    process.env.ADMIN_URL = 'https://admin.example.com';
    EmailOutbox.create = async () => {
      const err = new Error('supplier raw error TOKEN SECRET l93@example.test');
      err.code = 'SUPPLIER_RAW_FAILURE';
      throw err;
    };
    const outcome = await sendEmail({
      to: 'l93_persist@example.test',
      subject: 's',
      purpose: 'reset',
      link: 'https://h5.example/reset-password?token=SECRET-L93',
    });
    assert.equal(outcome.delivered, false);
    assert.equal(outcome.reason, 'outbox-persist-failed');
    const record = records.find((item) => item.event === 'email_outbox.persist_failed');
    assert.ok(record, '必须记录受控的落库失败事件');
    assert.equal(record.fields && record.fields.stage, 'persist');
    const serialized = JSON.stringify(records);
    assert.ok(!serialized.includes('supplier raw error'), '日志不得包含供应商原始错误');
    assert.ok(!serialized.includes('SECRET-L93'), '日志不得包含链接凭证');
    assert.ok(!serialized.includes('l93_persist@example.test'), '日志不得包含收件邮箱');
  } finally {
    EmailOutbox.create = realCreate;
    logger.warn = realWarn;
    logger.error = realError;
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevFrontend === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = prevFrontend;
    if (prevAdmin === undefined) delete process.env.ADMIN_URL;
    else process.env.ADMIN_URL = prevAdmin;
  }
});

test('L93 投递/落库故障下两端找回公开合同一致且日志脱敏', async () => {
  const { NEUTRAL_FORGOT_MESSAGE } = require(path.join(API_DIR, 'lib', 'public-responses'));
  const mailerPath = require.resolve(path.join(API_DIR, 'lib', 'mailer'));
  const realMailer = require(mailerPath);
  const { logger } = require(path.join(API_DIR, 'lib', 'logger'));

  const prevJwtSecret = process.env.JWT_SECRET;
  const prevClientKey = process.env.CLIENT_KEY;
  const prevAdminKey = process.env.ADMIN_KEY;
  const prevDeployment = process.env.APP_DEPLOYMENT;
  const realWarn = logger.warn;
  const realError = logger.error;
  const records = [];
  logger.warn = (event, message, fields) => records.push({ level: 'warn', event, message, fields });
  logger.error = (event, message, fields) => records.push({ level: 'error', event, message, fields });

  let failureMode = 'throw';
  let server = null;
  try {
    process.env.JWT_SECRET = JWT_SECRET;
    process.env.CLIENT_KEY = CLIENT_KEY;
    process.env.ADMIN_KEY = ADMIN_KEY;
    delete process.env.APP_DEPLOYMENT;

    // 用测试替身模拟投递或 outbox 写入故障；路由必须先取到替身再装配。
    require.cache[mailerPath].exports = Object.assign({}, realMailer, {
      sendEmail: async () => {
        if (failureMode === 'throw') {
          const err = new Error('supplier raw error TOKEN SECRET-L93');
          err.code = 'SMTP_TRANSPORT_FAILURE';
          throw err;
        }
        return { delivered: false, channel: 'unconfigured', reason: 'outbox-persist-failed' };
      },
    });
    delete require.cache[require.resolve(path.join(API_DIR, 'app'))];
    const app = require(path.join(API_DIR, 'app'));
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const jsonHeaders = { 'Content-Type': 'application/json', key: CLIENT_KEY };

    const email = `l93_fault_${Date.now()}@example.test`;
    const reg = await fetch(`${base}/api/client/user/loginOrSignUp`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ name: 'L93 Fault', email, password: PASSWORD }),
    });
    assert.equal((await reg.json()).status, true);

    const expected = { status: true, message: NEUTRAL_FORGOT_MESSAGE };
    const adminEmails = [];
    for (const mode of ['throw', 'return-false']) {
      failureMode = mode;
      const clientRes = await fetch(`${base}/api/client/user/forgotPassword`, {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ email }),
      });
      assert.equal(clientRes.status, 200, '投递故障不得变成 5xx');
      assert.deepEqual(await clientRes.json(), expected, '客户端公开合同必须保持一致');

      const adminEmail = `l93_fault_admin_${Date.now()}@example.test`;
      adminEmails.push(adminEmail);
      const Admin = require(path.join(API_DIR, 'models', 'Admin'));
      await Admin.create({ name: 'L93 Fault Admin', email: adminEmail, password: PASSWORD });
      const adminRes = await fetch(`${base}/api/admin/admin/forgotPassword`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', key: ADMIN_KEY },
        body: JSON.stringify({ email: adminEmail }),
      });
      assert.equal(adminRes.status, 200, '后台投递故障不得变成 5xx');
      assert.deepEqual(await adminRes.json(), expected, '后台公开合同必须保持一致');
    }

    const serialized = JSON.stringify(records);
    assert.ok(serialized.includes('forgot_password.delivery_failed'), '客户端故障必须有可分辨阶段');
    assert.ok(serialized.includes('admin_forgot_password.delivery_failed'), '后台故障必须有可分辨阶段');
    const stageRecords = records.filter(
      (item) => item.event === 'forgot_password.delivery_failed' || item.event === 'admin_forgot_password.delivery_failed'
    );
    assert.ok(stageRecords.every((item) => item.fields && item.fields.stage === 'deliver'));
    assert.ok(!serialized.includes(email), '日志不得包含客户端收件邮箱');
    for (const adminEmail of adminEmails) {
      assert.ok(!serialized.includes(adminEmail), '日志不得包含后台收件邮箱');
    }
    assert.ok(!serialized.includes('SECRET-L93'), '日志不得包含链接凭证');
    assert.ok(!serialized.includes('supplier raw error'), '日志不得包含供应商原始错误');
  } finally {
    require.cache[mailerPath].exports = realMailer;
    logger.warn = realWarn;
    logger.error = realError;
    if (server) await new Promise((resolve) => server.close(resolve));
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
    if (prevClientKey === undefined) delete process.env.CLIENT_KEY;
    else process.env.CLIENT_KEY = prevClientKey;
    if (prevAdminKey === undefined) delete process.env.ADMIN_KEY;
    else process.env.ADMIN_KEY = prevAdminKey;
    if (prevDeployment === undefined) delete process.env.APP_DEPLOYMENT;
    else process.env.APP_DEPLOYMENT = prevDeployment;
  }
});
