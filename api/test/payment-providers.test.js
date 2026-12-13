'use strict';

/**
 * L30 统一支付渠道显示及配置状态（回归）。
 *
 * 验收：渠道按可用/待联调/关闭呈现；每个可见渠道带后端模式、运营市场与测试证据；
 * 未接通渠道 purchasable=false，客户端不出现对应购买入口。
 *
 * 单元层：describePaymentProviders 的状态机与字段完整性。
 * 隔离集成层：retrieveSettingsForUser / fetchSettingByAdmin 返回同一份渠道目录，
 * 且响应不携带任何私密字段名或取值。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const mongoose = require('mongoose');
const { resolveTestMongoUri, connectTestMongoose, createTestConnection, dropGuarded } = require('./helpers/test-db');

const {
  describePaymentProviders,
  describeWebCheckout,
  PAYMENT_PROVIDER_IDS,
} = require('../lib/payment-providers');

const API_DIR = path.resolve(__dirname, '..');
const PORT = 18131;
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l30_providers');
const CLIENT_KEY = 'l30-client-key';
const ADMIN_KEY = 'l30-admin-key-0123456789';
const JWT_SECRET = 'l30-jwt-secret-0123456789';
const PASSWORD = 'L30-Passw0rd!';
const SECRET_MARKERS = ['sk_live_L30_TEST_STRIPE_SECRET', 'rzp_secret_L30_TEST'];

let child = null;
let conn = null;

// ---------- 单元：状态机 ----------

function baseSetting(overrides = {}) {
  return {
    stripeSwitch: true,
    razorPaySwitch: false,
    flutterWaveSwitch: false,
    googlePlaySwitch: true,
    currency: { countryCode: 'USA', currencyCode: 'USD' },
    ...overrides,
  };
}

test('单元：Stripe 可用时可购买，其余渠道均不可购买', () => {
  const rows = describePaymentProviders(baseSetting(), { stripeEnabled: true });
  assert.deepEqual(rows.map((r) => r.id), PAYMENT_PROVIDER_IDS);

  const stripe = rows.find((r) => r.id === 'stripe');
  assert.equal(stripe.state, 'available');
  assert.equal(stripe.purchasable, true);
  assert.equal(stripe.orderLoop, true);
  assert.ok(stripe.evidence.length > 0, '可见渠道必须带测试证据');
  assert.equal(stripe.market.countryCode, 'USA');
  assert.equal(stripe.market.currencyCode, 'USD');

  for (const id of ['razorpay', 'flutterwave', 'googleplay', 'paypal', 'cashfree', 'paystack']) {
    const row = rows.find((r) => r.id === id);
    assert.equal(row.purchasable, false, `${id} 未接通不得可购买`);
    assert.ok(['pending', 'off'].includes(row.state), `${id} 状态应为待联调或关闭`);
    assert.ok(row.backendMode, `${id} 必须声明后端模式`);
    assert.equal(row.market.currencyCode, 'USD', `${id} 必须带运营市场`);
  }
});

test('单元：已配置但未接订单闭环的渠道为待联调，未配置为关闭', () => {
  const rows = describePaymentProviders(
    baseSetting({ razorPaySwitch: true, razorPayId: 'rzp_test_xxx', flutterWaveId: 'FW_TEST' }),
    { stripeEnabled: false }
  );
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(byId.stripe.state, 'off');
  assert.equal(byId.razorpay.state, 'pending');
  assert.equal(byId.flutterwave.state, 'pending');
  assert.equal(byId.googleplay.state, 'pending');
  assert.equal(byId.paypal.state, 'off');
  assert.equal(byId.cashfree.state, 'off');
  assert.equal(byId.paystack.state, 'off');
});

test('单元：渠道目录字段不含私密配置名', () => {
  const rows = describePaymentProviders(baseSetting(), { stripeEnabled: true });
  const forbidden = ['stripeSecretKey', 'razorSecretKey', 'razorPayId', 'flutterWaveId'];
  for (const row of rows) {
    for (const key of Object.keys(row)) assert.ok(!forbidden.includes(key), `渠道目录不得暴露私密字段名：${key}`);
  }
});

test('H5 结账同时校验服务端开关、覆盖来源和公钥环境，私钥误填时拒绝写入与下发', () => {
  const { toPublicSetting } = require('../lib/public-settings');
  const { pickSettingUpdate } = require('../lib/setting-policy');
  const env = { PAYMENT_GATEWAY_MODE: 'test', STRIPE_PUBLISHABLE_KEY: 'pk_test_abc' };
  const override = { stripePublishableKey: 'pk_live_abc' };
  assert.deepEqual(describeWebCheckout({}, true, env), {
    enabled: true, mode: 'test', source: 'runtime', issue: '',
  });
  assert.equal(describeWebCheckout({}, false, env).enabled, false);
  assert.equal(describeWebCheckout({}, true, { NODE_ENV: 'test' }).issue, 'missing');
  assert.deepEqual(describeWebCheckout(override, true, env), {
    enabled: false, mode: 'test', source: 'setting', issue: 'mismatch',
  });
  assert.equal(describeWebCheckout(override, true, { NODE_ENV: 'production' }).enabled, true);
  assert.equal(pickSettingUpdate({ stripePublishableKey: '' }).ok, true);
  assert.equal(pickSettingUpdate(override).ok, true);
  for (const key of [SECRET_MARKERS[0], {}, 'pk_test_', 'pk_fake_abc']) {
    const bad = { stripePublishableKey: key };
    assert.equal(describeWebCheckout(bad, true, env).issue, 'invalid');
    assert.equal(toPublicSetting(bad, env).stripePublishableKey, '');
    assert.equal(toPublicSetting({}, { STRIPE_PUBLISHABLE_KEY: key }).stripePublishableKey, '');
    assert.equal(pickSettingUpdate(bad).ok, false);
  }
});

// ---------- 隔离集成（self-boot） ----------

before(async () => {
  if (process.env.PAYMENT_PROVIDERS_SELF_BOOT !== '1') return;
  conn = await createTestConnection(MONGO_URI);
  await dropGuarded(conn);
  const Setting = require(path.join(API_DIR, 'models', 'Setting'));
  await conn.db.collection('settings').insertOne({
    siteName: 'Lume Drama',
    stripeSwitch: true,
    stripePublishableKey: 'pk_test_L30',
    stripeSecretKey: SECRET_MARKERS[0],
    razorSecretKey: SECRET_MARKERS[1],
    currency: { name: 'US Dollar', symbol: '$', countryCode: 'USA', currencyCode: 'USD', isDefault: true },
  });
  await conn.close();

  child = spawn(process.execPath, ['server.js'], {
    cwd: API_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      MONGO_URI,
      CLIENT_KEY,
      ADMIN_KEY,
      JWT_SECRET,
      PAYMENT_ADAPTER: 'sandbox',
      NODE_ENV: 'test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => process.stdout.write(`[api] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stderr.write(`[api:err] ${chunk}`));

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
  assert.ok(ready, 'API 未在 30s 内就绪');
  await connectTestMongoose(MONGO_URI);
  conn = mongoose.connection;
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
  if (conn) {
    await dropGuarded(conn);
    await mongoose.disconnect();
  }
});

test('集成：客户端渠道目录完整，仅 Stripe 可购买且不带私密值', async (t) => {
  if (!conn || conn.readyState !== 1) return t.skip('需要隔离库');
  const res = await fetch(`${BASE}/api/client/setting/retrieveSettingsForUser`, {
    headers: { key: CLIENT_KEY },
  });
  assert.equal(res.status, 200);
  const text = await res.text();
  const body = JSON.parse(text);
  assert.equal(body.setting.payments.stripe.webEnabled, true);
  const providers = body.setting.payments.providers;
  assert.deepEqual(providers.map((p) => p.id), PAYMENT_PROVIDER_IDS);
  const purchasable = providers.filter((p) => p.purchasable).map((p) => p.id);
  assert.deepEqual(purchasable, ['stripe'], '只有闸门+订单闭环齐备的 Stripe 可购买');
  for (const marker of SECRET_MARKERS) {
    assert.ok(!text.includes(marker), `渠道状态响应泄露私密取值：${marker}`);
  }
});

test('集成：后台可读到同一渠道目录与 H5 状态，私密配置仅在数据库保留', async (t) => {
  if (!conn || conn.readyState !== 1) return t.skip('需要隔离库');
  const Admin = require(path.join(API_DIR, 'models', 'Admin'));
  // Admin 的 pre-save 会自行哈希，这里必须传明文（与 L10/L27 夹具一致）
  await Admin.create({ name: 'Boss', email: 'l30-admin@example.test', password: PASSWORD, isActive: true });

  const login = await fetch(`${BASE}/api/admin/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: ADMIN_KEY },
    body: JSON.stringify({ email: 'l30-admin@example.test', password: PASSWORD }),
  });
  assert.equal(login.status, 200);
  const token = (await login.json()).token;

  const res = await fetch(`${BASE}/api/admin/setting/fetchSettingByAdmin`, {
    headers: { key: ADMIN_KEY, Authorization: token },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.data.paymentProviders.map((p) => p.id), PAYMENT_PROVIDER_IDS);
  assert.equal(body.data.webCheckout.enabled, true);
  assert.equal(body.data.webCheckout.source, 'setting');
  assert.ok([null, 'resend', 'smtp'].includes(body.data.mailChannel));
  assert.deepEqual(body.data.ads, {
    rewardEnabled: body.data.adRewardSwitch === true,
    unlockEnabled: body.data.adUnlockSwitch === true,
  });
  const stored = await conn.db.collection('settings').findOne({});
  for (const [i, key] of ['stripeSecretKey', 'razorSecretKey'].entries()) {
    assert.equal(stored[key], SECRET_MARKERS[i]);
    assert.equal(body.data.configuredSecrets[key], true);
    assert.equal(Object.hasOwn(body.data, key), false);
    assert.equal(JSON.stringify(body).includes(SECRET_MARKERS[i]), false);
  }
});
