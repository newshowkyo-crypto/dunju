'use strict';

/**
 * L10 公开设置响应模型回归（V10）。
 *
 * 单元层：toPublicSetting 只输出允许列表字段，私密清单字段一律剥离。
 * 集成层：客户端 retrieveSettingsForUser 不含任何私密字段/取值（含嵌套递归检查）；
 *         后台仅返回敏感字段的配置状态，普通保存不会清空已存凭据；
 *         更新设置的请求处理过程日志不携带真实密钥。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const mongoose = require('mongoose');
const { resolveTestMongoUri, connectTestMongoose, createTestConnection, dropGuarded } = require('./helpers/test-db');

const {
  PUBLIC_SETTING_PATHS,
  PRIVATE_SETTING_PATHS,
  toPublicSetting,
} = require('../lib/public-settings');

const SECRET_MARKERS = {
  stripeSecretKey: 'sk_live_L10_TEST_STRIPE_SECRET',
  razorSecretKey: 'rzp_secret_L10_TEST',
  resendApiKey: 're_L10_TEST_RESEND',
  awsSecretKey: 'aws_secret_L10_TEST',
  doSecretKey: 'do_secret_L10_TEST',
  baiduSecretKey: 'baidu_secret_L10_TEST',
  aliyunTranslateAccessKeySecret: 'aliyun_secret_L10_TEST',
  doAccessKey: 'do_access_id_L10',
  awsAccessKey: 'aws_access_id_L10',
  aliyunTranslateAccessKeyId: 'aliyun_access_id_L10',
  baiduApiKey: 'baidu_access_L10',
  baiduTranslateSecret: 'baidu_translate_L10',
  privateKey: { client_email: 'service-account@test.iam.gserviceaccount.com' },
};

test('toPublicSetting：允许列表字段保留，私密字段剥离', () => {
  const input = {
    siteName: 'LumeDrama',
    siteLogo: '/uploads/logo.png',
    stripePublishableKey: 'pk_test_xxx',
    currency: { name: 'USD', symbol: '$' },
    storage: { local: true },
    ...SECRET_MARKERS,
  };
  const projected = toPublicSetting(input);
  assert.equal(projected.siteName, 'LumeDrama');
  assert.equal(projected.stripePublishableKey, 'pk_test_xxx');
  assert.deepEqual(projected.currency, { name: 'USD', symbol: '$' });
  for (const key of PRIVATE_SETTING_PATHS) {
    assert.ok(!(key in projected), `私密字段不应出现在公开投影：${key}`);
  }
});

test('toPublicSetting：Stripe 公开键读取凭证运行时投影兜底', () => {
  const fromEnv = toPublicSetting({ siteName: 'X' }, { STRIPE_PUBLISHABLE_KEY: 'pk_test_env' });
  assert.equal(fromEnv.stripePublishableKey, 'pk_test_env');
  // Setting 已填写时以 Setting 为准，环境投影不覆盖。
  const fromSetting = toPublicSetting(
    { stripePublishableKey: 'pk_test_setting' },
    { STRIPE_PUBLISHABLE_KEY: 'pk_test_env' }
  );
  assert.equal(fromSetting.stripePublishableKey, 'pk_test_setting');
});

test('公开/私密清单不相交且允许列表非空', () => {
  assert.ok(PUBLIC_SETTING_PATHS.length > 0);
  const intersection = PUBLIC_SETTING_PATHS.filter((key) => PRIVATE_SETTING_PATHS.includes(key));
  assert.deepEqual(intersection, []);
});

// ===== 集成层 =====

const API_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.L10_API_PORT || 18110);
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l10_public_settings');
const CLIENT_KEY = 'l10-client-key';
const ADMIN_KEY = 'l10-admin-key-0123456789';
const JWT_SECRET = 'l10-jwt-secret-0123456789';
const ACCOUNT = { name: 'L10 Admin', email: 'l10-admin@example.test', password: 'L10-Passw0rd!' };

let child = null;

before(async () => {
  const conn = await createTestConnection(MONGO_URI);
  try {
    await dropGuarded(conn);
    await conn.close();
  } catch {
    await conn.close();
  }
  await connectTestMongoose(MONGO_URI);
  const Setting = require(path.join(API_DIR, 'models', 'Setting'));
  await Setting.create({
    siteName: 'LumeDrama',
    siteLogo: '/uploads/LumeDrama/admin/ui/logo.png',
    stripePublishableKey: 'pk_test_L10',
    privacyPolicyLink: 'https://example.test/privacy',
    ...SECRET_MARKERS,
  });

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
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => process.stdout.write(`[api] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stderr.write(`[api] ${chunk}`));

  const deadline = Date.now() + 30000;
  let ready = false;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) {
        ready = true;
        break;
      }
    } catch {
      /* retry */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.ok(ready, `API 未在 30s 内就绪（端口 ${PORT} 可能被其他实例占用）`);
});

after(async () => {
  if (child && child.exitCode === null && !child.killed) {
    child.kill('SIGTERM');
    await Promise.race([
      new Promise((resolve) => child.once('exit', resolve)),
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ]);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  await mongoose.disconnect();
  const conn = await createTestConnection(MONGO_URI);
  try {
    await dropGuarded(conn);
  } finally {
    await conn.close();
  }
});

function collectStrings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((item) => collectStrings(item, out));
  else if (value && typeof value === 'object') {
    Object.entries(value).forEach(([key, item]) => {
      out.push(key);
      collectStrings(item, out);
    });
  }
  return out;
}

test('集成：客户端设置响应不含私密字段名与取值', async () => {
  const res = await fetch(`${BASE}/api/client/setting/retrieveSettingsForUser`, {
    headers: { key: CLIENT_KEY },
  });
  assert.equal(res.status, 200);
  const text = await res.text();
  const body = JSON.parse(text);

  assert.equal(body.status, true);
  assert.equal(body.setting.siteName, 'LumeDrama');
  assert.equal(body.setting.privacyPolicyLink, 'https://example.test/privacy');

  const strings = collectStrings(body);
  for (const key of PRIVATE_SETTING_PATHS) {
    assert.ok(!strings.includes(key), `响应出现私密字段名：${key}`);
  }
  for (const marker of Object.values(SECRET_MARKERS)) {
    for (const piece of collectStrings(marker)) {
      assert.ok(!text.includes(piece), `响应出现私密取值：${piece}`);
    }
  }
});

test('集成：后台查看、保存和切换只显示凭据状态，普通更新不清空凭据', async () => {
  const Admin = require(path.join(API_DIR, 'models', 'Admin'));
  await Admin.create({ ...ACCOUNT });
  const login = await fetch(`${BASE}/api/admin/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: ADMIN_KEY },
    body: JSON.stringify({ email: ACCOUNT.email, password: ACCOUNT.password }),
  });
  const loginBody = await login.json();
  assert.equal(login.status, 200);
  const token = loginBody.token;

  const res = await fetch(`${BASE}/api/admin/setting/fetchSettingByAdmin`, {
    headers: { key: ADMIN_KEY, Authorization: token },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  const assertMasked = (result) => {
    assert.equal(result.status, true);
    for (const [key, marker] of Object.entries(SECRET_MARKERS)) {
      assert.equal(result.data.configuredSecrets[key], true, key);
      assert.ok(!(key in result.data), key);
      assert.ok(!JSON.stringify(result).includes(typeof marker === 'string' ? marker : marker.client_email));
    }
  };
  assertMasked(body);
  assert.equal(body.data.stripePublishableKey, 'pk_test_L10');
  for (const [route, payload] of [
    ['updateSetting', { siteName: 'Test edit' }],
    ['handleSwitch', { type: 'stripeSwitch', value: false }],
    ['handleStorageSwitch', { type: 'local' }],
  ]) {
    const saved = await fetch(`${BASE}/api/admin/setting/${route}`, {
      method: 'PUT',
      headers: { key: ADMIN_KEY, Authorization: token, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    assert.equal(saved.status, 200);
    assertMasked(await saved.json());
  }
  const stored = await mongoose.model('Setting').findOne().lean();
  assert.equal(stored.siteName, 'Test edit');
  for (const [key, marker] of Object.entries(SECRET_MARKERS)) assert.deepEqual(stored[key], marker);
});

test('集成：更新设置时处理过程日志不携带真实密钥', async () => {
  const Admin = require(path.join(API_DIR, 'models', 'Admin'));
  const login = await fetch(`${BASE}/api/admin/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: ADMIN_KEY },
    body: JSON.stringify({ email: ACCOUNT.email, password: ACCOUNT.password }),
  });
  const token = (await login.json()).token;

  const logs = [];
  const originalLog = console.log;
  const originalError = console.error;
  console.log = (...args) => logs.push(args.join(' '));
  console.error = (...args) => logs.push(args.join(' '));
  let res;
  try {
    res = await fetch(`${BASE}/api/admin/setting/updateSetting`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        key: ADMIN_KEY,
        Authorization: token,
      },
      body: JSON.stringify({ stripeSecretKey: SECRET_MARKERS.stripeSecretKey }),
    });
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
  assert.equal(res.status, 200);
  const joined = logs.join('\n');
  assert.ok(!joined.includes(SECRET_MARKERS.stripeSecretKey), '更新日志包含真实密钥');
});

test('空站只读访问不建站，首次后台加载保留关闭的收款和奖励开关', async () => {
  const Setting = mongoose.model('Setting');
  await Setting.deleteMany({});
  const read = () => fetch(BASE + '/api/client/setting/retrieveSettingsForUser', { headers: { key: CLIENT_KEY } });
  const response = await read();
  assert.equal(response.status, 200);
  const { setting } = await response.json();
  assert.equal(await Setting.countDocuments(), 0);
  assert.equal(setting.payments.stripe.enabled, false);
  assert.equal(setting.payments.stripe.webEnabled, false);
  assert.ok(setting.payments.providers.every((item) => item.state === 'off'));
  assert.equal(setting.stripePublishableKey, undefined);
  assert.deepEqual(setting.ads, { rewardEnabled: false, unlockEnabled: false });
  assert.ok(Object.values(setting.featureFlags).every((enabled) => !enabled));
  const login = await fetch(BASE + '/api/admin/admin/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json', key: ADMIN_KEY },
    body: JSON.stringify({ email: ACCOUNT.email, password: ACCOUNT.password }),
  });
  const headers = { key: ADMIN_KEY, Authorization: (await login.json()).token };
  const admin = await fetch(BASE + '/api/admin/setting/fetchSettingByAdmin', { headers });
  assert.equal((await admin.json()).status, true);
  const row = await Setting.findOne().lean();
  assert.equal(row.stripeSwitch, false);
  assert.equal(row.googlePlaySwitch, false);
  assert.equal(row.loginRewardSwitch, false);
  assert.equal(row.referralRewardSwitch, false);
  assert.equal(row.currency.currencyCode, 'USD');
});
