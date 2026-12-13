'use strict';

/**
 * L26 只对有效支付结果幂等履约（回归）。
 *
 * 验收：按 Stripe 官方请求形式验签；事件有可重放记录与唯一键；校验订单账户、
 * 金额与币种；重复/延迟/乱序事件只产生一份流水和权益；异常事件可追踪。
 *
 * 隔离环境：库 lumedrama_l26_webhook，端口 18128；使用 stripe 测试签名工具，
 * 不触达真实网关。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('path');
const mongoose = require('mongoose');
const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');
const stripe = require('stripe')('sk_test_l26');

const {
  assertEventMatchesOrder,
  constructWebhookEvent,
  handlePaymentEvent,
} = require('../services/payments/fulfill');
const { createPendingOrder } = require('../services/order-service');

const API_DIR = path.resolve(__dirname, '..');
const PORT = 18128;
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l26_webhook');
const CLIENT_KEY = 'l26-client-key';
const WEBHOOK_SECRET = 'whsec_l26';

let child = null;
let conn = null;

// ---------- 单元 ----------

test('事件与订单核验：金额/币种/orderId 不符即拒绝', () => {
  const order = {
    _id: 'order-1',
    amountMinor: 799,
    currencyCode: 'USD',
    user: 'user-1',
    productType: 'coin',
  };
  const intent = {
    id: 'pi_1',
    amount: 799,
    currency: 'usd',
    metadata: { orderId: 'order-1' },
  };
  assert.doesNotThrow(() => assertEventMatchesOrder({ data: { object: intent } }, order));

  assert.throws(
    () => assertEventMatchesOrder({ data: { object: { ...intent, amount: 899 } } }, order),
    /amount/i
  );
  assert.throws(
    () =>
      assertEventMatchesOrder({ data: { object: { ...intent, currency: 'eur' } } }, order),
    /currency/i
  );
  assert.throws(
    () =>
      assertEventMatchesOrder(
        { data: { object: { ...intent, metadata: { orderId: 'order-2' } } } },
        order
      ),
    /order/i
  );
});

test('webhook 验签：合法签名通过，缺失/伪造被拒', () => {
  const payload = JSON.stringify({ id: 'evt_unit', type: 'payment_intent.succeeded' });
  const header = stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
  const event = constructWebhookEvent({
    body: Buffer.from(payload),
    signature: header,
    secret: WEBHOOK_SECRET,
    secretKey: 'sk_test_l26',
  });
  assert.equal(event.id, 'evt_unit');

  assert.throws(() =>
    constructWebhookEvent({
      body: Buffer.from(payload),
      signature: header,
      secret: 'whsec_other',
      secretKey: 'sk_test_l26',
    })
  );
  assert.throws(() =>
    constructWebhookEvent({
      body: Buffer.from(payload),
      signature: '',
      secret: WEBHOOK_SECRET,
      secretKey: 'sk_test_l26',
    })
  );
});

// ---------- 自举集成 ----------

async function waitReady(timeoutMs = 30000) {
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
  throw new Error(`API 未就绪：${last}`);
}

const oid = (v) => new mongoose.Types.ObjectId(String(v));

async function userCoins(userId) {
  const row = await conn.db.collection('users').findOne({ _id: oid(userId) });
  return row ? row.coins : null;
}

before(async () => {
  if (process.env.MARKET_FULFILL_SELF_BOOT !== '1') return;

  child = spawn(process.execPath, ['server.js'], {
    cwd: API_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      MONGO_URI,
      CLIENT_KEY,
      ADMIN_KEY: 'l26-admin-key',
      JWT_SECRET: 'l26-jwt-secret',
      STRIPE_SECRET_KEY: 'sk_test_l26',
      STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
      NODE_ENV: 'test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => process.stdout.write(`[api] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stderr.write(`[api:err] ${chunk}`));
  await waitReady();

  // 测试进程需要默认 mongoose 连接（服务层模型走默认连接）
  await connectTestMongoose(MONGO_URI);
  conn = mongoose.connection;
  await dropGuarded(conn);
  await conn.db.collection('settings').insertOne({
    siteName: 'Lume Drama',
    stripeSwitch: true,
    currency: { name: 'US Dollar', symbol: '$', countryCode: 'USA', currencyCode: 'USD', isDefault: true },
  });
  await conn.db.collection('coinplans').insertOne({
    coin: 100,
    bonusCoin: 10,
    price: 9.99,
    offerPrice: 7.99,
    isActive: true,
  });
  await conn.db.collection('vipplans').insertOne({
    validity: 1,
    validityType: 'month',
    price: 19.99,
    offerPrice: 0,
    tags: 'vip',
    isActive: true,
  });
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

function postWebhook(payload, { secret = WEBHOOK_SECRET, signature } = {}) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const sig =
    signature === undefined
      ? stripe.webhooks.generateTestHeaderString({ payload: body, secret })
      : signature;
  return fetch(`${BASE}/api/webhook/stripe`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'stripe-signature': sig },
    body,
  });
}

function succeededEvent({ eventId, intent }) {
  return {
    id: eventId,
    object: 'event',
    type: 'payment_intent.succeeded',
    data: { object: intent },
  };
}

function intentFor(order, overrides = {}) {
  return {
    id: order.paymentIntentId,
    object: 'payment_intent',
    amount: order.amountMinor,
    currency: String(order.currencyCode || '').toLowerCase(),
    status: 'succeeded',
    metadata: { orderId: String(order._id) },
    ...overrides,
  };
}

async function setOrderIntent(order, paymentIntentId) {
  await conn.db
    .collection('orders')
    .updateOne({ _id: order._id }, { $set: { paymentIntentId } });
  order.paymentIntentId = paymentIntentId;
  return order;
}

async function register(email) {
  const res = await fetch(`${BASE}/api/client/user/loginOrSignUp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: CLIENT_KEY },
    body: JSON.stringify({ name: 'L26 User', email, password: 'L26-Passw0rd!' }),
  });
  const json = await res.json();
  assert.equal(res.status, 200, JSON.stringify(json));
  return json.data.user;
}

async function makeCoinOrder(userId) {
  const plan = await conn.db.collection('coinplans').findOne();
  return createPendingOrder({
    userId,
    productType: 'coin',
    productId: String(plan._id),
    currencyCode: 'USD',
    amountMinor: 799,
    offerAmountMinor: 799,
    price: 9.99,
    offerPrice: 7.99,
    gateway: 'stripe',
  });
}

async function makeVipOrder(userId) {
  const plan = await conn.db.collection('vipplans').findOne();
  return createPendingOrder({
    userId,
    productType: 'vip',
    productId: String(plan._id),
    currencyCode: 'USD',
    amountMinor: 1999,
    offerAmountMinor: 1999,
    price: 19.99,
    offerPrice: 19.99,
    gateway: 'stripe',
  });
}

test('缺签名/伪造签名一律 400 且不产生事件记录', async (t) => {
  guard(t);
  const order = await makeCoinOrder(new mongoose.Types.ObjectId());
  const body = JSON.stringify(succeededEvent({ eventId: 'evt_bad_sig', intent: intentFor(order) }));

  const missing = await fetch(`${BASE}/api/webhook/stripe`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  });
  assert.equal(missing.status, 400);
  const forged = await postWebhook(body, { signature: 't=1,v1=deadbeef' });
  assert.equal(forged.status, 400);

  const rows = await conn.db.collection('paymentevents').countDocuments({ eventId: 'evt_bad_sig' });
  assert.equal(rows, 0, '验签失败不得落事件');
});

test('有效成功事件：履约一次，重复投递只读一份流水', async (t) => {
  guard(t);
  const user = await register(`l26-coin-${Date.now()}@example.test`);
  const order = await makeCoinOrder(user._id);
  await setOrderIntent(order, 'pi_l26_coin_1');

  const coinsBefore = await userCoins(user._id);
  const res = await postWebhook(
    succeededEvent({ eventId: 'evt_l26_coin_ok', intent: intentFor(order) })
  );
  const json = await res.json();
  assert.equal(res.status, 200, JSON.stringify(json));
  assert.equal(json.status, true);
  assert.equal(json.duplicate, undefined);

  const stored = await conn.db.collection('orders').findOne({ _id: order._id });
  assert.equal(stored.status, 'success');
  assert.equal(await userCoins(user._id) - coinsBefore, 110);
  const payments = await conn.db
    .collection('paymenthistories')
    .find({ uniqueId: 'pi_l26_coin_1' })
    .toArray();
  assert.equal(payments.length, 1);
  const eventRows = await conn.db.collection('paymentevents').find({ eventId: 'evt_l26_coin_ok' }).toArray();
  assert.equal(eventRows.length, 1);
  assert.equal(eventRows[0].status, 'processed');

  // 重复投递同一事件：幂等，不新增流水/权益
  const replay = await postWebhook(
    succeededEvent({ eventId: 'evt_l26_coin_ok', intent: intentFor(order) })
  );
  assert.equal(replay.status, 200);
  const replayJson = await replay.json();
  assert.equal(replayJson.duplicate, true);
  assert.equal(await userCoins(user._id) - coinsBefore, 110);
  const paymentsAfter = await conn.db
    .collection('paymenthistories')
    .find({ uniqueId: 'pi_l26_coin_1' })
    .toArray();
  assert.equal(paymentsAfter.length, 1);
});

test('金额或币种不符：事件记为 failed 且不履约', async (t) => {
  guard(t);
  const user = await register(`l26-mismatch-${Date.now()}@example.test`);
  const order = await makeCoinOrder(user._id);
  await setOrderIntent(order, 'pi_l26_mismatch');
  const coinsBefore = await userCoins(user._id);

  const res = await postWebhook(
    succeededEvent({
      eventId: 'evt_l26_mismatch',
      intent: intentFor(order, { amount: 899 }),
    })
  );
  assert.equal(res.status, 500);
  const stored = await conn.db.collection('orders').findOne({ _id: order._id });
  assert.equal(stored.status, 'pending', '校验失败不得履约');
  const events = await conn.db.collection('paymentevents').find({ eventId: 'evt_l26_mismatch' }).toArray();
  assert.equal(events.length, 1);
  assert.equal(events[0].status, 'failed');
  assert.match(events[0].lastError || '', /amount/i);
  assert.equal(await userCoins(user._id), coinsBefore, '校验失败不得改动余额');
});

test('未知意图与失败事件重试：可追踪并恢复', async (t) => {
  guard(t);
  const unknown = await postWebhook(
    succeededEvent({
      eventId: 'evt_l26_unknown',
      intent: { id: 'pi_missing', amount: 799, currency: 'usd', metadata: {} },
    })
  );
  assert.equal(unknown.status, 500);
  let eventRow = await conn.db.collection('paymentevents').findOne({ eventId: 'evt_l26_unknown' });
  assert.equal(eventRow.status, 'failed');

  // 预置 failed 事件后再次投递合法事件：允许重试并最终处理
  const user = await register(`l26-retry-${Date.now()}@example.test`);
  const order = await makeCoinOrder(user._id);
  await setOrderIntent(order, 'pi_l26_retry');
  await conn.db.collection('paymentevents').insertOne({
    provider: 'stripe',
    eventId: 'evt_l26_retry',
    type: 'payment_intent.succeeded',
    status: 'failed',
    lastError: 'previous attempt failed',
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const retry = await postWebhook(
    succeededEvent({ eventId: 'evt_l26_retry', intent: intentFor(order) })
  );
  assert.equal(retry.status, 200);
  const stored = await conn.db.collection('orders').findOne({ _id: order._id });
  assert.equal(stored.status, 'success');
  eventRow = await conn.db.collection('paymentevents').findOne({ eventId: 'evt_l26_retry' });
  assert.equal(eventRow.status, 'processed');
});

test('VIP 成功事件：开通一次且乱序 processing 不影响', async (t) => {
  guard(t);
  const user = await register(`l26-vip-${Date.now()}@example.test`);
  const order = await makeVipOrder(user._id);
  await setOrderIntent(order, 'pi_l26_vip');

  const processing = await postWebhook({
    id: 'evt_l26_vip_processing',
    object: 'event',
    type: 'payment_intent.processing',
    data: { object: intentFor(order) },
  });
  assert.equal(processing.status, 200);
  const afterProcessing = await conn.db.collection('users').findOne({ _id: oid(user._id) });
  assert.equal(afterProcessing.isVip, false);

  const ok = await postWebhook(
    succeededEvent({ eventId: 'evt_l26_vip_ok', intent: intentFor(order) })
  );
  assert.equal(ok.status, 200);
  const afterOk = await conn.db.collection('users').findOne({ _id: oid(user._id) });
  assert.equal(afterOk.isVip, true);
  assert.ok(afterOk.planExpiry);
  const vipPayments = await conn.db
    .collection('paymenthistories')
    .find({ user: oid(user._id), planType: 'vip' })
    .toArray();
  assert.equal(vipPayments.length, 1);
  assert.equal(vipPayments[0].uniqueId, 'pi_l26_vip');
  const stored = await conn.db.collection('orders').findOne({ _id: order._id });
  assert.equal(stored.status, 'success');
});
