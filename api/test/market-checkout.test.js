'use strict';

/**
 * L69 地区报价与最小单位扣款（回归）。
 *
 * 验收：
 *  - 真实 Stripe 适配器模块可加载，且只对批准的网关模式启用；
 *  - USD / JPY / VND 的展示、测试渠道扣款、账单与授予使用同一份整数报价快照；
 *  - 已配置市场但缺报价、或市场被撤销时，新订单在创建前被拒绝且无副作用；
 *  - 订单锁定商品权益与 VIP 有效期，履约不再回读当前套餐；
 *  - 未知历史币种显式保留 UNKNOWN / proven=false，绝不归为 USD。
 *
 * 隔离环境：库 lumedrama_l69_checkout，端口 18169；仅 127.0.0.1 与合成数据。
 * 自举开关：MARKET_CHECKOUT_SELF_BOOT=1。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const mongoose = require('mongoose');
const { resolveTestMongoUri, connectTestMongoose, createTestConnection, dropGuarded } = require('./helpers/test-db');

const { assertCheckoutAllowed } = require('../lib/checkout-policy');
const {
  describeHistoricalCurrency,
  backfillOrdersFromPaymentHistory,
} = require('../lib/market-pricing');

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

test('真实 Stripe 适配器可加载，非法密钥被拒', () => {
  const stripe = require('../services/payments/stripe');
  const adapter = stripe.buildStripeAdapter({ secretKey: 'sk_test_l69' });
  assert.equal(adapter.type, 'stripe');
  assert.equal(typeof adapter.createPaymentIntent, 'function');
  assert.throws(() => stripe.buildStripeAdapter({ secretKey: 'pk_test_l69' }), /Invalid Stripe secret key/);
});

test('网关模式与密钥前缀必须匹配：只批准对应模式', () => {
  const { isStripeKeyApprovedForMode, resolveGatewayMode } = require('../config/payment-gateway');

  assert.deepEqual(resolveGatewayMode({ NODE_ENV: 'production' }), {
    mode: 'live',
    source: 'node-env',
  });
  assert.deepEqual(resolveGatewayMode({ NODE_ENV: 'test' }), { mode: 'test', source: 'node-env' });
  assert.deepEqual(resolveGatewayMode({ NODE_ENV: 'test', PAYMENT_GATEWAY_MODE: 'live' }), {
    mode: 'live',
    source: 'env',
  });

  assert.equal(isStripeKeyApprovedForMode({ mode: 'test', key: 'sk_test_l69' }), true);
  assert.equal(isStripeKeyApprovedForMode({ mode: 'test', key: 'sk_live_l69' }), false);
  assert.equal(isStripeKeyApprovedForMode({ mode: 'live', key: 'sk_live_l69' }), true);
  assert.equal(isStripeKeyApprovedForMode({ mode: 'live', key: 'sk_test_l69' }), false);
  assert.equal(isStripeKeyApprovedForMode({ mode: 'test', key: '' }), false);
});

test('结算准入按 ISO 小数位换算：USD 两位、JPY/VND 零小数位不乘 100', () => {
  setEnv({ adapter: 'sandbox', key: undefined, nodeEnv: 'test' });

  const usd = assertCheckoutAllowed({
    setting: { stripeSwitch: true, currency: { currencyCode: 'USD', countryCode: 'USA' } },
    plan: { coin: 100, bonusCoin: 10, price: 9.99, offerPrice: 7.5, isActive: true },
    kind: 'coin',
  });
  assert.equal(usd.ok, true);
  assert.equal(usd.amount, 750);

  const jpy = assertCheckoutAllowed({
    setting: { stripeSwitch: true, currency: { currencyCode: 'JPY', countryCode: 'JPN' } },
    plan: { coin: 100, bonusCoin: 10, price: 1200, offerPrice: 1000, isActive: true },
    kind: 'coin',
  });
  assert.equal(jpy.ok, true);
  assert.equal(jpy.amount, 1000, 'JPY 最小单位即主单位，禁止再乘 100');
  assert.equal(jpy.currency, 'jpy');

  const vnd = assertCheckoutAllowed({
    setting: { stripeSwitch: true, currency: { currencyCode: 'VND', countryCode: 'VNM' } },
    plan: { coin: 100, bonusCoin: 10, price: 23000, isActive: true },
    kind: 'coin',
  });
  assert.equal(vnd.ok, true);
  assert.equal(vnd.amount, 23000);

  setEnv({
    PAYMENT_ADAPTER: ENV_SNAPSHOT.PAYMENT_ADAPTER,
    STRIPE_SECRET_KEY: ENV_SNAPSHOT.STRIPE_SECRET_KEY,
    NODE_ENV: ENV_SNAPSHOT.NODE_ENV,
  });
});

test('订单权益快照：金币锁 coin/bonusCoin，VIP 锁 validity/validityType/tags', () => {
  const { buildBenefitSnapshot } = require('../lib/market-quote');
  assert.deepEqual(
    buildBenefitSnapshot('coin', { _id: 'p1', coin: 100, bonusCoin: 10 }),
    { coin: 100, bonusCoin: 10 }
  );
  assert.deepEqual(
    buildBenefitSnapshot('vip', { _id: 'p2', validity: 1, validityType: 'month', tags: 'vip' }),
    { validity: 1, validityType: 'month', tags: 'vip' }
  );
});

test('未知历史币种显式 UNKNOWN / proven=false，不归为 USD', () => {
  assert.deepEqual(describeHistoricalCurrency(null), { code: 'UNKNOWN', proven: false });
  assert.deepEqual(describeHistoricalCurrency({ currencyCode: 'XYZ' }), {
    code: 'XYZ',
    proven: false,
  });
  const rows = backfillOrdersFromPaymentHistory([{ price: 9.99, offerPrice: 7.99 }], {});
  assert.equal(rows[0].currencyCode, 'UNKNOWN');
  assert.equal(rows[0].amountMinor, 0);
  assert.equal(rows[0].currencyProven, false);
});

// ===== 集成层（自举） =====

const API_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.L69_API_PORT || 18169);
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l69_checkout', 'L69_MONGO_URI');
const CLIENT_KEY = 'l69-client-key';
const PASSWORD = 'L69-Passw0rd!';

let child = null;
let conn = null;
let coinPlanId = '';
let vipPlanId = '';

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
  throw new Error(`API ${PORT} 未就绪：${last}`);
}

before(async () => {
  if (process.env.MARKET_CHECKOUT_SELF_BOOT !== '1') return;

  const bootstrap = await createTestConnection(MONGO_URI);
  await dropGuarded(bootstrap);
  await bootstrap.close();

  child = spawn(process.execPath, ['server.js'], {
    cwd: API_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      MONGO_URI,
      CLIENT_KEY,
      ADMIN_KEY: 'l69-admin-key',
      JWT_SECRET: 'l69-jwt-secret',
      PAYMENT_ADAPTER: 'sandbox',
      NODE_ENV: 'test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => process.stdout.write(`[api] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stderr.write(`[api:err] ${chunk}`));
  await waitForReady();

  await connectTestMongoose(MONGO_URI);
  conn = mongoose.connection;

  const Market = require('../models/Market');
  const OfferPrice = require('../models/OfferPrice');
  const CoinPlan = require('../models/CoinPlan');
  const VipPlan = require('../models/VipPlan');

  await conn.db.collection('settings').insertOne({
    siteName: 'Lume Drama',
    stripeSwitch: true,
    currency: { name: 'US Dollar', symbol: '$', countryCode: 'USA', currencyCode: 'USD', isDefault: true },
  });

  const [us, jp, vn, mx, sa] = await Market.create([
    { countryCode: 'US', languageTag: 'en-US', quoteCurrencyCode: 'USD', settlementCurrencyCode: 'USD', isActive: true },
    { countryCode: 'JP', languageTag: 'ja-JP', quoteCurrencyCode: 'JPY', settlementCurrencyCode: 'JPY', isActive: true },
    { countryCode: 'VN', languageTag: 'vi-VN', quoteCurrencyCode: 'VND', settlementCurrencyCode: 'VND', isActive: true },
    { countryCode: 'MX', languageTag: 'es-MX', quoteCurrencyCode: 'MXN', settlementCurrencyCode: 'MXN', isActive: true },
    { countryCode: 'SA', languageTag: 'ar-SA', quoteCurrencyCode: 'SAR', settlementCurrencyCode: 'SAR', isActive: false },
  ]);

  const coin = await CoinPlan.create({
    coin: 100,
    bonusCoin: 10,
    price: 9.99,
    offerPrice: 7.99,
    isActive: true,
  });
  const vip = await VipPlan.create({
    validity: 1,
    validityType: 'month',
    price: 19.99,
    offerPrice: 0,
    tags: 'vip',
    isActive: true,
  });
  coinPlanId = String(coin._id);
  vipPlanId = String(vip._id);

  await OfferPrice.create([
    { market: us._id, productType: 'coin', productId: coinPlanId, currencyCode: 'USD', amountMinor: 999, offerAmountMinor: 799, priceVersion: 1, isActive: true },
    { market: us._id, productType: 'vip', productId: vipPlanId, currencyCode: 'USD', amountMinor: 1999, offerAmountMinor: 1999, priceVersion: 1, isActive: true },
    { market: jp._id, productType: 'coin', productId: coinPlanId, currencyCode: 'JPY', amountMinor: 1200, offerAmountMinor: 1000, priceVersion: 1, isActive: true },
    { market: vn._id, productType: 'coin', productId: coinPlanId, currencyCode: 'VND', amountMinor: 23000, offerAmountMinor: 21000, priceVersion: 1, isActive: true },
  ]);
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

function guard(t) {
  if (!conn || conn.readyState !== 1) return t.skip('需要隔离库');
}

function headers(token, region) {
  const h = { key: CLIENT_KEY, 'Content-Type': 'application/json' };
  if (token) h.Authorization = `Bearer ${token}`;
  if (region) h['x-region'] = region;
  return h;
}

async function register(email) {
  const res = await fetch(`${BASE}/api/client/user/loginOrSignUp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: CLIENT_KEY },
    body: JSON.stringify({ name: 'L69 User', email, password: PASSWORD }),
  });
  const json = await res.json();
  assert.equal(res.status, 200, JSON.stringify(json));
  return json.data;
}

const oid = (v) => new mongoose.Types.ObjectId(String(v));

async function userCoins(userId) {
  const row = await conn.db.collection('users').findOne({ _id: oid(userId) });
  return row ? row.coins : null;
}

async function postCoinPayment(token, { region, currency }) {
  return fetch(`${BASE}/api/client/coinplan/processStripePayment`, {
    method: 'POST',
    headers: headers(token, region),
    body: JSON.stringify({ coinPlanId, token: 'pm_test', currency }),
  });
}

test('展示：无地区信号回退站点 USD，最小单位 999/799', async (t) => {
  guard(t);
  const res = await fetch(`${BASE}/api/client/coinplan/fetchCoinplanByUser`, {
    headers: headers(),
  });
  assert.equal(res.status, 200);
  const json = await res.json();
  const coin = json.data.find((row) => row._id === coinPlanId);
  assert.ok(coin);
  assert.equal(coin.currencyCode, 'USD');
  assert.equal(coin.amountMinor, 999);
  assert.equal(coin.offerAmountMinor, 799);
});

test('展示：US/JP 市场报价币种与零小数位金额正确', async (t) => {
  guard(t);
  const usRes = await fetch(`${BASE}/api/client/coinplan/fetchCoinplanByUser?region=us`, {
    headers: headers(),
  });
  const usJson = await usRes.json();
  const usCoin = usJson.data.find((row) => row._id === coinPlanId);
  assert.equal(usCoin.currencyCode, 'USD');
  assert.equal(usCoin.amountMinor, 999);
  assert.equal(usCoin.offerAmountMinor, 799);

  const jpRes = await fetch(`${BASE}/api/client/coinplan/fetchCoinplanByUser?region=jp`, {
    headers: headers(),
  });
  const jpJson = await jpRes.json();
  const jpCoin = jpJson.data.find((row) => row._id === coinPlanId);
  assert.equal(jpCoin.currencyCode, 'JPY');
  assert.equal(jpCoin.amountMinor, 1200);
  assert.equal(jpCoin.offerAmountMinor, 1000);

  const vipRes = await fetch(`${BASE}/api/client/vipPlan/fetchVipPlanByUser?region=jp`, {
    headers: headers(),
  });
  const vipJson = await vipRes.json();
  const jpVip = vipJson.vipPlan.find((row) => row._id === vipPlanId);
  assert.equal(jpVip.available, false, 'JP 未配置 VIP 报价时不得伪造价格');
  assert.equal(jpVip.amountMinor, null);
});

test('展示：已配置市场但缺报价时该计划不可售且不伪造金额', async (t) => {
  guard(t);
  const res = await fetch(`${BASE}/api/client/coinplan/fetchCoinplanByUser?region=mx`, {
    headers: headers(),
  });
  const json = await res.json();
  const coin = json.data.find((row) => row._id === coinPlanId);
  assert.equal(coin.currencyCode, 'MXN');
  assert.equal(coin.available, false);
  assert.equal(coin.amountMinor, null);
});

test('扣款：USD 沙箱成功，订单/账单使用 799 最小单位并发放 110 金币', async (t) => {
  guard(t);
  const { token, user } = await register(`l69-usd-${Date.now()}@example.test`);
  const before = await userCoins(user._id);
  const res = await postCoinPayment(token, { region: 'us', currency: 'usd' });
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.status, true);

  const order = await conn.db.collection('orders').findOne({ _id: oid(json.data.orderId) });
  assert.equal(order.currencyCode, 'USD');
  assert.equal(order.amountMinor, 799);
  assert.equal(order.offerAmountMinor, 799);
  assert.equal(order.priceVersion, 1);
  assert.equal(order.benefits.coin, 100);
  assert.equal(order.benefits.bonusCoin, 10);
  assert.equal(await userCoins(user._id) - before, 110);

  const payments = await conn.db
    .collection('paymenthistories')
    .find({ user: oid(user._id), planType: 'coin' })
    .toArray();
  assert.equal(payments.length, 1);
  assert.equal(payments[0].amountMinor, 799);
  assert.equal(payments[0].currencyCode, 'USD');
  assert.equal(payments[0].coin, 100);
  assert.equal(payments[0].bonusCoin, 10);
});

test('扣款：JPY/VND 零小数位按整数最小单位扣款与入账', async (t) => {
  guard(t);
  const jpy = await register(`l69-jpy-${Date.now()}@example.test`);
  const jpyBefore = await userCoins(jpy.user._id);
  const jpyRes = await postCoinPayment(jpy.token, { region: 'jp', currency: 'jpy' });
  assert.equal(jpyRes.status, 200);
  const jpyJson = await jpyRes.json();
  const jpyOrder = await conn.db.collection('orders').findOne({ _id: oid(jpyJson.data.orderId) });
  assert.equal(jpyOrder.currencyCode, 'JPY');
  assert.equal(jpyOrder.amountMinor, 1000, 'JPY 报价 1000 最小单位不得乘 100');
  assert.equal(await userCoins(jpy.user._id) - jpyBefore, 110);
  const jpyPayments = await conn.db
    .collection('paymenthistories')
    .find({ user: oid(jpy.user._id), planType: 'coin' })
    .toArray();
  assert.equal(jpyPayments[0].amountMinor, 1000);
  assert.equal(jpyPayments[0].currencyCode, 'JPY');

  const vnd = await register(`l69-vnd-${Date.now()}@example.test`);
  const vndBefore = await userCoins(vnd.user._id);
  const vndRes = await postCoinPayment(vnd.token, { region: 'vn', currency: 'vnd' });
  assert.equal(vndRes.status, 200);
  const vndJson = await vndRes.json();
  const vndOrder = await conn.db.collection('orders').findOne({ _id: oid(vndJson.data.orderId) });
  assert.equal(vndOrder.currencyCode, 'VND');
  assert.equal(vndOrder.amountMinor, 21000);
  assert.equal(await userCoins(vnd.user._id) - vndBefore, 110);
  const vndPayments = await conn.db
    .collection('paymenthistories')
    .find({ user: oid(vnd.user._id), planType: 'coin' })
    .toArray();
  assert.equal(vndPayments[0].amountMinor, 21000);
  assert.equal(vndPayments[0].currencyCode, 'VND');
});

test('扣款：VIP 报价快照驱动的期限授予', async (t) => {
  guard(t);
  const { token, user } = await register(`l69-vip-${Date.now()}@example.test`);
  const res = await fetch(`${BASE}/api/client/vipPlan/processStripeVipPayment`, {
    method: 'POST',
    headers: headers(token, 'us'),
    body: JSON.stringify({ vipPlanId, token: 'pm_test', currency: 'usd' }),
  });
  assert.equal(res.status, 200);
  const json = await res.json();
  const order = await conn.db.collection('orders').findOne({ _id: oid(json.data.orderId) });
  assert.equal(order.productType, 'vip');
  assert.equal(order.amountMinor, 1999);
  assert.equal(order.benefits.validity, 1);
  assert.equal(order.benefits.validityType, 'month');
  const after = await conn.db.collection('users').findOne({ _id: oid(user._id) });
  assert.equal(after.isVip, true);
  assert.ok(after.planExpiry);
  const months = (new Date(after.planExpiry).getTime() - Date.now()) / (30 * 24 * 3600 * 1000);
  assert.ok(months > 0.8 && months < 1.2, `VIP 应约 1 个月，实际 ${months}`);
});

test('拒绝：缺报价市场、撤销市场、跨区币种均不产生订单', async (t) => {
  guard(t);
  const { token } = await register(`l69-reject-${Date.now()}@example.test`);
  const before = await conn.db.collection('orders').countDocuments({});

  const missingOffer = await postCoinPayment(token, { region: 'mx', currency: 'mxn' });
  assert.equal(missingOffer.status, 400);
  assert.match((await missingOffer.json()).message, /region/i);

  const revoked = await postCoinPayment(token, { region: 'sa', currency: 'sar' });
  assert.equal(revoked.status, 400);

  const wrongCurrency = await postCoinPayment(token, { region: 'jp', currency: 'usd' });
  assert.equal(wrongCurrency.status, 400);

  assert.equal(await conn.db.collection('orders').countDocuments({}), before);
});

test('履约：订单锁定权益，不回读已被修改的当前套餐', async (t) => {
  guard(t);
  const { user } = await register(`l69-lock-coin-${Date.now()}@example.test`);
  const { createPendingOrder, attachPaymentIntent } = require('../services/order-service');
  const { handlePaymentEvent } = require('../services/payments/fulfill');

  const before = await userCoins(user._id);
  const order = await createPendingOrder({
    userId: user._id,
    productType: 'coin',
    productId: coinPlanId,
    currencyCode: 'USD',
    amountMinor: 799,
    offerAmountMinor: 799,
    priceVersion: 1,
    gateway: 'sandbox',
    benefits: { coin: 100, bonusCoin: 10 },
  });
  await attachPaymentIntent(order, { paymentIntentId: 'pi_l69_lock' });
  // 下单后篡改当前套餐：履约必须仍按订单快照发放
  await conn.db
    .collection('coinplans')
    .updateOne({ _id: oid(coinPlanId) }, { $set: { coin: 999, bonusCoin: 999 } });

  const result = await handlePaymentEvent({
    id: `evt_l69_lock_${Date.now()}`,
    object: 'event',
    type: 'payment_intent.succeeded',
    data: {
      object: {
        id: 'pi_l69_lock',
        amount: 799,
        currency: 'usd',
        status: 'succeeded',
        metadata: { orderId: String(order._id) },
      },
    },
  });
  assert.equal(result.status, 'processed');
  assert.equal(await userCoins(user._id) - before, 110, '必须按订单锁定权益发放');
  const payments = await conn.db
    .collection('paymenthistories')
    .find({ user: oid(user._id), planType: 'coin' })
    .toArray();
  assert.equal(payments[0].coin, 100);
  assert.equal(payments[0].bonusCoin, 10);
});

test('履约：订单锁定 VIP 有效期，不回读已被修改的当前套餐', async (t) => {
  guard(t);
  const { user } = await register(`l69-lock-vip-${Date.now()}@example.test`);
  const { createPendingOrder } = require('../services/order-service');
  const { grantVip } = require('../services/vip-policy');

  const order = await createPendingOrder({
    userId: user._id,
    productType: 'vip',
    productId: vipPlanId,
    currencyCode: 'USD',
    amountMinor: 1999,
    offerAmountMinor: 1999,
    priceVersion: 1,
    gateway: 'sandbox',
    benefits: { validity: 1, validityType: 'month', tags: 'vip' },
  });
  await conn.db
    .collection('vipplans')
    .updateOne({ _id: oid(vipPlanId) }, { $set: { validity: 12, validityType: 'month' } });

  const result = await grantVip({
    userId: user._id,
    plan: { _id: vipPlanId, validity: 12, validityType: 'month', tags: 'vip', price: 19.99 },
    paymentIntentId: `pi_l69_lock_vip_${Date.now()}`,
    order,
  });
  assert.equal(result.duplicate, false);
  const months = (new Date(result.planExpiry).getTime() - Date.now()) / (30 * 24 * 3600 * 1000);
  assert.ok(months > 0.8 && months < 1.2, `VIP 应按订单锁定的 1 个月，实际 ${months}`);
});
