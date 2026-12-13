'use strict';

/**
 * L16 结算准入与模拟发货边界回归。
 *
 * 单元层：assertCheckoutAllowed / describePaymentOptions 的配置矩阵——
 * 开关关闭、币种配置错误、停用套餐、非法价格、地区/币种不可售、无支付配置，
 * 以及隔离测试适配器的沙箱放行。
 * 集成层：两套隔离实例（开放=沙箱适配器；关闭=无密钥且开关关闭）：
 *   - 开放环境：未登录 401；金币/VIP 沙箱发货后钱包、流水、权益一致；
 *     停用套餐与跨区币种被拒且不产生任何副作用；公开设置含 payments 状态。
 *   - 关闭环境：开关关闭时订单创建被拒，钱包/流水/权益保持原状；
 *     即使打开开关但无服务端密钥仍拒绝（Payment is not configured）。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const mongoose = require('mongoose');
const { resolveTestMongoUri, createTestConnection, dropGuarded } = require('./helpers/test-db');

// L75：两套隔离实例库均带本次运行后缀，种子、子服务与直连共用同一 URI。
const OPEN_MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l16_open');
const CLOSED_MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l16_closed');
const bcrypt = require('bcryptjs');

const { assertCheckoutAllowed, describePaymentOptions } = require('../lib/checkout-policy');

// ===== 单元层 =====

const ENV_SNAPSHOT = {
  PAYMENT_ADAPTER: process.env.PAYMENT_ADAPTER,
  STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
  NODE_ENV: process.env.NODE_ENV,
};

function setEnv({ adapter, key, nodeEnv = 'test' }) {
  if (adapter === undefined) delete process.env.PAYMENT_ADAPTER;
  else process.env.PAYMENT_ADAPTER = adapter;
  if (key === undefined) delete process.env.STRIPE_SECRET_KEY;
  else process.env.STRIPE_SECRET_KEY = key;
  process.env.NODE_ENV = nodeEnv;
}

const BASE_SETTING = {
  stripeSwitch: true,
  currency: { currencyCode: 'USD', countryCode: 'USA' },
};
const COIN_PLAN = { coin: 100, bonusCoin: 10, price: 9.99, offerPrice: 7.5, isActive: true };
const VIP_PLAN = { validity: 1, validityType: 'month', price: 19.99, isActive: true };

test('单元：开关关闭/币种配置错误/停用套餐/非法价格均拒绝', () => {
  setEnv({ adapter: undefined, key: undefined });

  const off = assertCheckoutAllowed({
    setting: { ...BASE_SETTING, stripeSwitch: false },
    plan: COIN_PLAN,
    kind: 'coin',
  });
  assert.equal(off.status, 400);
  assert.equal(off.message, 'Payment is disabled');

  const noCurrency = assertCheckoutAllowed({
    setting: { ...BASE_SETTING, currency: { name: 'USD' } },
    plan: COIN_PLAN,
    kind: 'coin',
  });
  assert.equal(noCurrency.message, 'Currency is not configured');

  const badCountry = assertCheckoutAllowed({
    setting: { ...BASE_SETTING, currency: { currencyCode: 'USD', countryCode: 'U' } },
    plan: COIN_PLAN,
    kind: 'coin',
  });
  assert.equal(badCountry.message, 'Currency is not configured');

  const inactive = assertCheckoutAllowed({
    setting: BASE_SETTING,
    plan: { ...COIN_PLAN, isActive: false },
    kind: 'coin',
  });
  assert.equal(inactive.message, 'Plan not available');

  // 有效价取 offerPrice>0 ? offerPrice : price，两者都非法才判配置错误
  const badPrice = assertCheckoutAllowed({
    setting: BASE_SETTING,
    plan: { ...COIN_PLAN, price: -1, offerPrice: 0 },
    kind: 'coin',
  });
  assert.equal(badPrice.message, 'Invalid plan configuration');

  const zeroCoin = assertCheckoutAllowed({
    setting: BASE_SETTING,
    plan: { ...COIN_PLAN, coin: 0 },
    kind: 'coin',
  });
  assert.equal(zeroCoin.message, 'Invalid plan configuration');

  const zeroValidity = assertCheckoutAllowed({
    setting: BASE_SETTING,
    plan: { ...VIP_PLAN, validity: 0 },
    kind: 'vip',
  });
  assert.equal(zeroValidity.message, 'Invalid plan configuration');
});

test('单元：地区/币种不可售拒绝；无适配器时拒绝；沙箱适配器放行', () => {
  setEnv({ adapter: undefined, key: undefined });

  const wrongRegion = assertCheckoutAllowed({
    setting: BASE_SETTING,
    plan: COIN_PLAN,
    kind: 'coin',
    currency: 'eur',
  });
  assert.equal(wrongRegion.status, 400);
  assert.equal(wrongRegion.message, 'Not available in your region');

  const noAdapter = assertCheckoutAllowed({
    setting: BASE_SETTING,
    plan: COIN_PLAN,
    kind: 'coin',
  });
  assert.equal(noAdapter.message, 'Payment is not configured');

  // 生产环境禁止沙箱适配器
  setEnv({ adapter: 'sandbox', key: undefined, nodeEnv: 'production' });
  const prodSandbox = assertCheckoutAllowed({
    setting: BASE_SETTING,
    plan: COIN_PLAN,
    kind: 'coin',
  });
  assert.equal(prodSandbox.message, 'Payment is not configured');

  setEnv({ adapter: 'sandbox', key: undefined, nodeEnv: 'test' });
  const sandbox = assertCheckoutAllowed({
    setting: BASE_SETTING,
    plan: COIN_PLAN,
    kind: 'coin',
  });
  assert.equal(sandbox.ok, true);
  assert.equal(sandbox.adapter.type, 'sandbox');
  assert.equal(sandbox.amount, 750); // offerPrice 7.5 → 750 分
  assert.equal(sandbox.currency, 'usd');
});

test('单元：describePaymentOptions 只暴露布尔可售状态', () => {
  setEnv({ adapter: undefined, key: undefined });
  assert.deepEqual(describePaymentOptions({ ...BASE_SETTING, stripeSwitch: false }), {
    stripe: { enabled: false },
  });
  assert.deepEqual(describePaymentOptions(BASE_SETTING), { stripe: { enabled: false } });

  setEnv({ adapter: 'sandbox' });
  assert.deepEqual(describePaymentOptions(BASE_SETTING), { stripe: { enabled: true } });

  setEnv({ adapter: undefined, key: 'sk_test_123' });
  assert.deepEqual(describePaymentOptions(BASE_SETTING), { stripe: { enabled: true } });
  assert.deepEqual(describePaymentOptions(null), { stripe: { enabled: false } });

  setEnv({
    PAYMENT_ADAPTER: ENV_SNAPSHOT.PAYMENT_ADAPTER,
    STRIPE_SECRET_KEY: ENV_SNAPSHOT.STRIPE_SECRET_KEY,
    NODE_ENV: ENV_SNAPSHOT.NODE_ENV,
  });
});

// ===== 集成层 =====

const API_DIR = path.resolve(__dirname, '..');
const OPEN_PORT = Number(process.env.L16_OPEN_PORT || 18116);
const CLOSED_PORT = Number(process.env.L16_CLOSED_PORT || 18117);
const CLIENT_KEY = 'l16-client-key';
const PASSWORD = 'CheckoutPassw0rd!16';
const JWT_SECRET = 'l16-integration-secret-0123456789';

let openChild = null;
let closedChild = null;
let connOpen = null;
let connClosed = null;
let openUser;
let closedUser;
let openCoinPlan;
let openInactiveCoinPlan;
let openVipPlan;
let openInactiveVipPlan;
let closedCoinPlan;
let closedVipPlan;

async function seedDatabase(uri, { switchOn }) {
  const conn = await createTestConnection(uri);
  await dropGuarded(conn);
  const userRows = await conn.db.collection('users').insertOne({
    name: 'Buyer',
    email: 'buyer@example.test',
    password: bcrypt.hashSync(PASSWORD, 10),
    coins: 0,
    coin: 0,
    isBlocked: false,
    sessionVersion: 0,
    likedVideos: [],
  });
  await conn.db.collection('settings').insertOne({
    siteName: 'Lume Drama',
    stripeSwitch: switchOn,
    stripePublishableKey: 'pk_test_l16',
    currency: { name: 'USD', symbol: '$', countryCode: 'USA', currencyCode: 'USD', isDefault: true },
    storage: { local: true, awsS3: false, digitalOcean: false },
  });
  const coinPlans = await conn.db.collection('coinplans').insertMany([
    { coin: 100, bonusCoin: 10, price: 9.99, offerPrice: 7.5, isActive: true },
    { coin: 999, bonusCoin: 0, price: 66, isActive: false },
  ]);
  const vipPlans = await conn.db.collection('vipplans').insertMany([
    { validity: 1, validityType: 'month', price: 19.99, tags: 'vip', isActive: true },
    { validity: 12, validityType: 'year', price: 99, tags: 'vip', isActive: false },
  ]);
  await conn.close();
  return {
    user: userRows.insertedId,
    coinPlan: coinPlans.insertedIds[0],
    inactiveCoinPlan: coinPlans.insertedIds[1],
    vipPlan: vipPlans.insertedIds[0],
    inactiveVipPlan: vipPlans.insertedIds[1],
  };
}

function spawnServer(port, envExtra) {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: API_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: 'test',
      CLIENT_KEY,
      ADMIN_KEY: 'l16-admin-key-0123456789',
      JWT_SECRET,
      RATE_LIMIT_MAX: '100000',
      AUTH_RATE_LIMIT_MAX: '10000',
      ...envExtra,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => process.stdout.write(`[api:${port}] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stderr.write(`[api:${port}] ${chunk}`));
  return child;
}

async function waitReady(base) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return;
    } catch {
      /* retry */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`API 未就绪：${base}`);
}

before(async () => {
  // 单元用例可能改过 env，显式清理后再起服务
  delete process.env.PAYMENT_ADAPTER;
  delete process.env.STRIPE_SECRET_KEY;

  const openSeed = await seedDatabase(OPEN_MONGO_URI, { switchOn: true });
  const closedSeed = await seedDatabase(CLOSED_MONGO_URI, { switchOn: false });
  openUser = openSeed.user;
  openCoinPlan = openSeed.coinPlan;
  openInactiveCoinPlan = openSeed.inactiveCoinPlan;
  openVipPlan = openSeed.vipPlan;
  openInactiveVipPlan = openSeed.inactiveVipPlan;
  closedUser = closedSeed.user;
  closedCoinPlan = closedSeed.coinPlan;
  closedVipPlan = closedSeed.vipPlan;

  openChild = spawnServer(OPEN_PORT, {
    MONGO_URI: OPEN_MONGO_URI,
    PAYMENT_ADAPTER: 'sandbox',
  });
  closedChild = spawnServer(CLOSED_PORT, {
    MONGO_URI: CLOSED_MONGO_URI,
  });
  await Promise.all([waitReady(`http://127.0.0.1:${OPEN_PORT}`), waitReady(`http://127.0.0.1:${CLOSED_PORT}`)]);

  connOpen = await createTestConnection(OPEN_MONGO_URI);
  connClosed = await createTestConnection(CLOSED_MONGO_URI);
});

after(async () => {
  for (const child of [openChild, closedChild]) {
    if (child && child.exitCode === null && !child.killed) {
      child.kill('SIGTERM');
      await Promise.race([
        new Promise((resolve) => child.once('exit', resolve)),
        new Promise((resolve) => setTimeout(resolve, 5000)),
      ]);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
  }
  for (const conn of [connOpen, connClosed]) {
    if (conn) {
      await dropGuarded(conn);
      await conn.close();
    }
  }
});

async function login(port) {
  const res = await fetch(`http://127.0.0.1:${port}/api/client/user/loginOrSignUp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: CLIENT_KEY },
    body: JSON.stringify({ email: 'buyer@example.test', password: PASSWORD }),
  });
  const body = await res.json();
  assert.equal(body.status, true, '登录失败');
  return body.data.token;
}

function headers(token) {
  return { key: CLIENT_KEY, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
}

test('集成（开放）：匿名支付请求一律 401', async () => {
  for (const [route, body] of [
    ['/api/client/coinplan/processStripePayment', { coinPlanId: String(openCoinPlan) }],
    ['/api/client/vipPlan/processStripeVipPayment', { vipPlanId: String(openVipPlan) }],
  ]) {
    const res = await fetch(`http://127.0.0.1:${OPEN_PORT}${route}`, {
      method: 'POST',
      headers: { key: CLIENT_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 401, route);
  }
});

test('集成（开放）：沙箱发货后订单、钱包、流水、权益一致', async () => {
  const token = await login(OPEN_PORT);

  const coinRes = await fetch(`http://127.0.0.1:${OPEN_PORT}/api/client/coinplan/processStripePayment`, {
    method: 'POST',
    headers: headers(token),
    body: JSON.stringify({ coinPlanId: String(openCoinPlan), token: 'pm_test', currency: 'usd' }),
  });
  assert.equal(coinRes.status, 200);
  const coinBody = await coinRes.json();
  assert.equal(coinBody.status, true);
  assert.match(coinBody.message, /sandbox/);

  const afterCoin = await connOpen.db.collection('users').findOne({ _id: openUser });
  assert.equal(afterCoin.coins, 110); // 100 + 10 bonus
  assert.equal(afterCoin.purchasedCoin, 110); // 已购币含赠送部分
  const paymentRows = await connOpen.db
    .collection('paymenthistories')
    .find({ user: openUser, planType: 'coin' })
    .toArray();
  assert.equal(paymentRows.length, 1);
  assert.equal(paymentRows[0].status, 'success');
  assert.match(paymentRows[0].uniqueId, /^pi_sandbox_/);
  const coinRows = await connOpen.db
    .collection('coinhistories')
    .find({ userId: openUser, type: 5 }) // COIN_PLAN
    .toArray();
  assert.equal(coinRows.length, 1);
  assert.equal(coinRows[0].coin, 110);

  const vipRes = await fetch(`http://127.0.0.1:${OPEN_PORT}/api/client/vipPlan/processStripeVipPayment`, {
    method: 'POST',
    headers: headers(token),
    body: JSON.stringify({ vipPlanId: String(openVipPlan), token: 'pm_test', currency: 'usd' }),
  });
  assert.equal(vipRes.status, 200);
  assert.match((await vipRes.json()).message, /sandbox/);

  const afterVip = await connOpen.db.collection('users').findOne({ _id: openUser });
  assert.equal(afterVip.isVip, true);
  assert.ok(afterVip.planExpiry);
  const vipRows = await connOpen.db
    .collection('paymenthistories')
    .find({ user: openUser, planType: 'vip' })
    .toArray();
  assert.equal(vipRows.length, 1);
  assert.equal(vipRows[0].status, 'success');
  // 钱包不受 VIP 购买影响
  assert.equal(afterVip.coins, 110);
});

test('集成（开放）：停用套餐与跨区币种被拒且无副作用', async () => {
  const token = await login(OPEN_PORT);

  const inactiveCoin = await fetch(
    `http://127.0.0.1:${OPEN_PORT}/api/client/coinplan/processStripePayment`,
    {
      method: 'POST',
      headers: headers(token),
      body: JSON.stringify({ coinPlanId: String(openInactiveCoinPlan), currency: 'usd' }),
    }
  );
  assert.equal(inactiveCoin.status, 400);
  assert.equal((await inactiveCoin.json()).message, 'Plan not available');

  const wrongRegion = await fetch(
    `http://127.0.0.1:${OPEN_PORT}/api/client/coinplan/processStripePayment`,
    {
      method: 'POST',
      headers: headers(token),
      body: JSON.stringify({ coinPlanId: String(openCoinPlan), currency: 'eur' }),
    }
  );
  assert.equal(wrongRegion.status, 400);
  assert.equal((await wrongRegion.json()).message, 'Not available in your region');

  const inactiveVip = await fetch(
    `http://127.0.0.1:${OPEN_PORT}/api/client/vipPlan/processStripeVipPayment`,
    {
      method: 'POST',
      headers: headers(token),
      body: JSON.stringify({ vipPlanId: String(openInactiveVipPlan), currency: 'usd' }),
    }
  );
  assert.equal(inactiveVip.status, 400);

  const user = await connOpen.db.collection('users').findOne({ _id: openUser });
  assert.equal(user.coins, 110); // 未变化
  const payments = await connOpen.db.collection('paymenthistories').countDocuments({ user: openUser });
  assert.equal(payments, 2); // 仅前两个成功订单
});

test('集成（开放）：公开设置包含真实可售状态且不含私密字段', async () => {
  const res = await fetch(
    `http://127.0.0.1:${OPEN_PORT}/api/client/setting/retrieveSettingsForUser`,
    { headers: { key: CLIENT_KEY } }
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.setting.payments.stripe.enabled, true);
  assert.equal('stripeSecretKey' in body.setting, false);
  assert.equal('resendApiKey' in body.setting, false);
});

test('集成（关闭）：开关关闭时支付被拒，订单/钱包/权益保持原状', async () => {
  const token = await login(CLOSED_PORT);

  const settings = await fetch(
    `http://127.0.0.1:${CLOSED_PORT}/api/client/setting/retrieveSettingsForUser`,
    { headers: { key: CLIENT_KEY } }
  );
  const settingsBody = await settings.json();
  assert.equal(settingsBody.setting.payments.stripe.enabled, false);

  const coinRes = await fetch(
    `http://127.0.0.1:${CLOSED_PORT}/api/client/coinplan/processStripePayment`,
    {
      method: 'POST',
      headers: headers(token),
      body: JSON.stringify({ coinPlanId: String(closedCoinPlan), currency: 'usd' }),
    }
  );
  assert.equal(coinRes.status, 400);
  assert.equal((await coinRes.json()).message, 'Payment is disabled');

  const vipRes = await fetch(
    `http://127.0.0.1:${CLOSED_PORT}/api/client/vipPlan/processStripeVipPayment`,
    {
      method: 'POST',
      headers: headers(token),
      body: JSON.stringify({ vipPlanId: String(closedVipPlan), currency: 'usd' }),
    }
  );
  assert.equal(vipRes.status, 400);
  assert.equal((await vipRes.json()).message, 'Payment is disabled');

  const user = await connClosed.db.collection('users').findOne({ _id: closedUser });
  assert.equal(user.coins, 0);
  assert.notEqual(user.isVip, true);
  assert.equal(await connClosed.db.collection('paymenthistories').countDocuments({ user: closedUser }), 0);
  assert.equal(await connClosed.db.collection('coinhistories').countDocuments({}), 0);
});

test('集成（关闭）：打开开关但无服务端密钥仍拒绝（fail closed）', async () => {
  const setting = await connClosed.db.collection('settings').findOne({});
  await connClosed.db
    .collection('settings')
    .updateOne({ _id: setting._id }, { $set: { stripeSwitch: true } });

  const token = await login(CLOSED_PORT);
  const coinRes = await fetch(
    `http://127.0.0.1:${CLOSED_PORT}/api/client/coinplan/processStripePayment`,
    {
      method: 'POST',
      headers: headers(token),
      body: JSON.stringify({ coinPlanId: String(closedCoinPlan), currency: 'usd' }),
    }
  );
  assert.equal(coinRes.status, 400);
  assert.equal((await coinRes.json()).message, 'Payment is not configured');

  const user = await connClosed.db.collection('users').findOne({ _id: closedUser });
  assert.equal(user.coins, 0);
  assert.equal(await connClosed.db.collection('paymenthistories').countDocuments({ user: closedUser }), 0);
});
