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
const { startTestApi, stopTestApiAndDropDb } = require('./helpers/selfboot-api');
const mongoose = require('mongoose');
const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');
const stripe = require('stripe')('sk_test_l26');

const {
  assertEventMatchesOrder,
  constructWebhookEvent,
  fulfillOrder,
  handlePaymentEvent,
} = require('../services/payments/fulfill');
const { createPendingOrder, markOrderTerminal } = require('../services/order-service');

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

const oid = (v) => new mongoose.Types.ObjectId(String(v));

async function userCoins(userId) {
  const row = await conn.db.collection('users').findOne({ _id: oid(userId) });
  return row ? row.coins : null;
}

before(async () => {
  if (process.env.MARKET_FULFILL_SELF_BOOT !== '1') return;

  conn = await connectTestMongoose(MONGO_URI);
  await dropGuarded(conn);
  child = await startTestApi({
    PORT,
    MONGO_URI,
    CLIENT_KEY,
    ADMIN_KEY: 'l26-admin-key',
    JWT_SECRET: 'l26-jwt-secret',
    STRIPE_SECRET_KEY: 'sk_test_l26',
    STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
  });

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
  await stopTestApiAndDropDb(child, conn);
});

function databaseReady(t) {
  if (conn && conn.readyState === 1) return true;
  if (process.env.MARKET_FULFILL_SELF_BOOT === '1') {
    throw new Error('MARKET_FULFILL_SELF_BOOT=1 时隔离库连接未就绪');
  }
  t.skip('需要隔离库');
  return false;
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

async function registerSession(email) {
  const res = await fetch(`${BASE}/api/client/user/loginOrSignUp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: CLIENT_KEY },
    body: JSON.stringify({ name: 'L26 User', email, password: 'L26-Passw0rd!' }),
  });
  const json = await res.json();
  assert.equal(res.status, 200, JSON.stringify(json));
  return json.data;
}

async function register(email) {
  return (await registerSession(email)).user;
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
  if (!databaseReady(t)) return;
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
  if (!databaseReady(t)) return;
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

test('同步履约读到旧快照，回调已抢先入账时不重复增加余额和已购金币', async (t) => {
  if (!databaseReady(t)) return;
  const CoinHistory = require('../models/CoinHistory');
  await CoinHistory.createIndexes();
  const user = await register(`l26-race-${Date.now()}@example.test`);
  const order = await makeCoinOrder(user._id);
  await setOrderIntent(order, 'pi_l26_credit_race');
  const intent = intentFor(order);
  const users = conn.db.collection('users');
  const before = await users.findOne({ _id: oid(user._id) });
  await handlePaymentEvent(succeededEvent({ eventId: 'evt_l26_credit_race', intent }));

  // 模拟同步请求先读到空流水，之后回调完成。保留真实唯一索引和写入路径。
  const miss = CoinHistory.findOne({ _id: new mongoose.Types.ObjectId() });
  t.mock.method(CoinHistory, 'findOne', () => miss, { times: 1 });
  const result = await fulfillOrder(order, intent);
  assert.equal(result.duplicate, true);
  const after = await users.findOne({ _id: oid(user._id) });
  for (const field of ['coin', 'coins', 'purchasedCoin']) {
    assert.equal(after[field] - (before[field] || 0), 110, field);
  }
  assert.equal(await CoinHistory.countDocuments({ bizKey: 'coin-purchase:' + intent.id }), 1);
  assert.equal(await conn.db.collection('paymenthistories').countDocuments({ uniqueId: intent.id }), 1);
});

function canceledEvent(order, eventId, overrides = {}) {
  return {
    id: eventId, object: 'event', type: 'payment_intent.canceled',
    data: { object: intentFor(order, { status: 'canceled', ...overrides }) },
  };
}

test('已验签的取消事件结束等待，重复投递不发放金币或会员，客户端查单可见', async (t) => {
  if (!databaseReady(t)) return;
  const { user, token } = await registerSession(`l26-cancel-${Date.now()}@example.test`);
  const coins = await userCoins(user._id);
  for (const create of [makeCoinOrder, makeVipOrder]) {
    const order = await create(user._id);
    await setOrderIntent(order, 'pi_l26_cancel_' + order.productType);
    if (order.productType === 'vip') {
      await conn.db.collection('orders').updateOne({ _id: order._id }, { $set: { status: 'processing' } });
    }
    const event = canceledEvent(order, 'evt_l26_cancel_' + order.productType);
    assert.equal((await postWebhook(event)).status, 200);
    const status = await fetch(`${BASE}/api/client/coinplan/fetchPaymentStatus?orderId=${order._id}`, {
      headers: { key: CLIENT_KEY, Authorization: `Bearer ${token}` },
    });
    assert.equal(status.status, 200);
    assert.equal((await status.json()).data.state, 'canceled');
    assert.equal((await (await postWebhook(event)).json()).duplicate, true);
    assert.equal((await postWebhook({ ...event, id: event.id + '_again' })).status, 200);
    const stored = await conn.db.collection('orders').findOne({ _id: order._id });
    assert.equal(stored.status, 'canceled');
    assert.ok(!stored.succeededAt);
    assert.equal(await conn.db.collection('paymenthistories').countDocuments({ uniqueId: order.paymentIntentId }), 0);
    assert.equal((await conn.db.collection('paymentevents').findOne({ eventId: event.id })).status, 'processed');
  }
  assert.equal(await userCoins(user._id), coins);
  assert.ok(!(await conn.db.collection('users').findOne({ _id: oid(user._id) })).plan);
});

test('取消事件校验金额、意图及对象状态，迟到时不覆盖既有终态', async (t) => {
  if (!databaseReady(t)) return;
  const user = await register(`l26-cancel-late-${Date.now()}@example.test`);
  const order = await makeCoinOrder(user._id);
  const orders = conn.db.collection('orders');
  assert.equal((await postWebhook(canceledEvent(order, 'evt_l26_empty_id', { id: '' }))).status, 500);
  await setOrderIntent(order, 'pi_l26_cancel_late');
  for (const event of [
    canceledEvent(order, 'evt_l26_cancel_amount', { amount: 800 }),
    canceledEvent(order, 'evt_l26_cancel_state', { status: 'processing' }),
    succeededEvent({ eventId: 'evt_l26_wrong_success', intent: intentFor(order, { status: 'canceled' }) }),
  ]) {
    assert.equal((await postWebhook(event)).status, 500);
    assert.equal((await orders.findOne({ _id: order._id })).status, 'pending');
  }
  for (const status of ['success', 'refunded', 'failed']) {
    await orders.updateOne({ _id: order._id }, { $set: { status } });
    assert.equal((await postWebhook(canceledEvent(order, 'evt_l26_after_' + status))).status, 200);
    assert.equal((await orders.findOne({ _id: order._id })).status, status);
  }
  assert.equal(await conn.db.collection('paymenthistories').countDocuments({ uniqueId: order.paymentIntentId }), 0);
});

test('过期快照不能覆盖首次成交时间或把已成交订单改为失败和取消', async (t) => {
  if (!databaseReady(t)) return;
  const order = await makeCoinOrder(new mongoose.Types.ObjectId());
  const first = new Date('2026-01-01T00:00:00Z');
  const orders = conn.db.collection('orders');
  await orders.updateOne({ _id: order._id }, { $set: { status: 'success', succeededAt: first } });

  for (const status of ['success', 'failed', 'canceled']) {
    const stale = { _id: order._id, status: 'pending' };
    await markOrderTerminal(stale, status);
    const saved = await orders.findOne({ _id: order._id });
    assert.equal(saved.status, 'success');
    assert.deepEqual(saved.succeededAt, first);
    assert.equal(stale.status, saved.status);
    assert.deepEqual(stale.succeededAt, first);
  }
});

test('退款后迟到的成功事件不能恢复订单或重新发放金币', async (t) => {
  if (!databaseReady(t)) return;
  const user = await register(`l26-refunded-${Date.now()}@example.test`);
  const order = await makeCoinOrder(user._id);
  await setOrderIntent(order, 'pi_l26_refunded');
  const first = new Date('2026-01-01T00:00:00Z');
  const orders = conn.db.collection('orders');
  await orders.updateOne({ _id: order._id }, { $set: { status: 'refunded', succeededAt: first } });
  const coins = await userCoins(user._id);
  const res = await postWebhook(
    succeededEvent({ eventId: 'evt_l26_late', intent: intentFor(order) })
  );
  assert.equal(res.status, 200);
  const saved = await orders.findOne({ _id: order._id });
  assert.equal(saved.status, 'refunded');
  assert.deepEqual(saved.succeededAt, first);
  assert.equal(await userCoins(user._id), coins);
  assert.equal(await conn.db.collection('paymenthistories').countDocuments({ uniqueId: order.paymentIntentId }), 0);
  await markOrderTerminal(order, 'success');
  assert.equal(order.status, 'refunded');
  assert.deepEqual(order.succeededAt, first);
});

test('金额或币种不符：事件记为 failed 且不履约', async (t) => {
  if (!databaseReady(t)) return;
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

test('支付元数据与订单账户或商品类型冲突时不发货，匹配后允许重试', async (t) => {
  if (!databaseReady(t)) return;
  const user = await register(`l26-metadata-${Date.now()}@example.test`);
  const order = await makeCoinOrder(user._id);
  await setOrderIntent(order, 'pi_l26_metadata');
  const coins = await userCoins(user._id);
  const eventId = 'evt_l26_metadata';
  const metadata = { orderId: String(order._id), userId: String(user._id), productType: 'coin' };
  const send = (overrides) => postWebhook(succeededEvent({
    eventId,
    intent: intentFor(order, { metadata: { ...metadata, ...overrides } }),
  }));
  for (const mismatch of [{ userId: String(new mongoose.Types.ObjectId()) }, { productType: 'vip' }]) {
    assert.equal((await send(mismatch)).status, 500);
    assert.equal((await conn.db.collection('paymentevents').findOne({ eventId })).status, 'failed');
    assert.equal((await conn.db.collection('orders').findOne({ _id: order._id })).status, 'pending');
    assert.equal(await userCoins(user._id), coins);
  }
  assert.equal((await send({})).status, 200);
  assert.equal(await userCoins(user._id) - coins, 110);
});

test('未知意图与失败事件重试：可追踪并恢复', async (t) => {
  if (!databaseReady(t)) return;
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
  if (!databaseReady(t)) return;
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
