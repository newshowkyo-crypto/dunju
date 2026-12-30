'use strict';

/**
 * L70 退款网关一致性与中断恢复（回归）。
 *
 * 验收：
 *  - USD 与零小数币种（JPY/VND）退款按最小单位口径登记；
 *  - 只有网关明确成功才反权益并计入实退，processing/failed 不扣权益；
 *  - 同幂等键重放只产生一笔；并发累计不超过订单金额；
 *  - 网关失败可原键重试，失败期间预留释放、重试后一次入账；
 *  - 中断的陈旧 pending 支付事件恢复后只发放一次，且使用下单时权益快照。
 *
 * 隔离环境：库 lumedrama_l70_refund，端口 18130；自举子进程用受控 sandbox
 * 退款适配器；失败/在途场景在测试进程内切换 stub，均不触达真实网关。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startTestApi, stopTestApiAndDropDb } = require('./helpers/selfboot-api');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');

const Order = require('../models/Order');
const RefundRecord = require('../models/RefundRecord');
const { createPendingOrder } = require('../services/order-service');
const { creditCoinPurchase } = require('../services/ledger');
const { grantVip } = require('../services/vip-policy');
const { handlePaymentEvent, recoverStalePaymentEvents } = require('../services/payments/fulfill');
const reconcile = require('../services/payments/reconcile');
const { describeRefund } = require('../services/payments/refund-gateway');

// L74：端口可覆盖，供统一自举矩阵固定互不冲突的端口。
const PORT = Number(process.env.L70_API_PORT || 18130);
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l70_refund');
const CLIENT_KEY = 'l70-client-key';
const ADMIN_KEY = 'l70-admin-key';
const WEBHOOK_SECRET = 'whsec_l70';
const PASSWORD = 'L70-Passw0rd!';

let child = null;
let conn = null;

// ---------- 单元 ----------

test('Stripe 退款状态归一化：成功才算实退，处理中/失败/取消均不 fulfilled', () => {
  const base = { id: 're_1', payment_intent: 'pi_1', amount: 100 };
  assert.deepEqual(describeRefund({ ...base, status: 'succeeded' }), {
    refundId: 're_1',
    paymentIntentId: 'pi_1',
    state: 'succeeded',
    fulfilled: true,
  });
  assert.equal(describeRefund({ ...base, status: 'pending' }).state, 'processing');
  assert.equal(describeRefund({ ...base, status: 'processing' }).fulfilled, false);
  assert.equal(describeRefund({ ...base, status: 'failed', failure_reason: 'card_declined' }).state, 'failed');
  assert.equal(describeRefund({ ...base, status: 'canceled' }).state, 'canceled');
});

// ---------- 自举集成 ----------

const oid = (v) => new mongoose.Types.ObjectId(String(v));

async function userRow(userId) {
  return conn.db.collection('users').findOne({ _id: oid(userId) });
}

function clientHeaders() {
  return { key: CLIENT_KEY, 'Content-Type': 'application/json' };
}

async function register(email) {
  const res = await fetch(`${BASE}/api/client/user/loginOrSignUp`, {
    method: 'POST',
    headers: clientHeaders(),
    body: JSON.stringify({ name: 'L70 User', email, password: PASSWORD }),
  });
  const json = await res.json();
  assert.equal(res.status, 200, JSON.stringify(json));
  return json.data.user;
}

async function adminLogin() {
  const res = await fetch(`${BASE}/api/admin/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: ADMIN_KEY },
    body: JSON.stringify({ email: 'boss@example.test', password: PASSWORD }),
  });
  const json = await res.json();
  assert.equal(res.status, 200, JSON.stringify(json));
  return json.token;
}

function adminHeaders(token) {
  return { key: ADMIN_KEY, Authorization: token, 'Content-Type': 'application/json' };
}

async function postFinance(token, url, body) {
  const res = await fetch(`${BASE}/api/admin/finance${url}`, {
    method: 'POST',
    headers: adminHeaders(token),
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

async function makeOrder(userId, { currencyCode = 'USD', amountMinor = 799, productType = 'coin', benefits = null } = {}) {
  const plan =
    productType === 'vip'
      ? await conn.db.collection('vipplans').findOne()
      : await conn.db.collection('coinplans').findOne();
  return createPendingOrder({
    userId,
    productType,
    productId: String(plan._id),
    currencyCode,
    amountMinor,
    offerAmountMinor: amountMinor,
    price: amountMinor,
    offerPrice: amountMinor,
    gateway: 'stripe',
    benefits,
  });
}

async function markPaid(order) {
  await conn.db.collection('orders').updateOne(
    { _id: order._id },
    { $set: { status: 'success', chargedAmountMinor: order.amountMinor } }
  );
}

async function seedCredit(order) {
  const plan = await conn.db.collection('coinplans').findOne();
  return creditCoinPurchase({
    userId: order.user,
    plan,
    paymentIntentId: order.paymentIntentId,
    order,
  });
}

before(async () => {
  if (process.env.MARKET_REFUND_SELF_BOOT !== '1') return;

  conn = await connectTestMongoose(MONGO_URI);
  await dropGuarded(conn);
  child = await startTestApi({
    PORT,
    MONGO_URI,
    CLIENT_KEY,
    ADMIN_KEY,
    JWT_SECRET: 'l70-jwt-secret',
    STRIPE_SECRET_KEY: 'sk_test_l70',
    STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    // HTTP 路径退款走受控 sandbox，绝不触达真实 Stripe。
    PAYMENT_ADAPTER: 'sandbox',
  });

  await conn.db.collection('settings').insertOne({
    siteName: 'Lume Drama',
    stripeSwitch: true,
    currency: { name: 'US Dollar', symbol: '$', countryCode: 'USA', currencyCode: 'USD', isDefault: true },
  });
  await conn.db.collection('coinplans').insertOne({
    coin: 100,
    bonusCoin: 10,
    price: 7.99,
    offerPrice: 7.99,
    isActive: true,
  });
  await conn.db.collection('vipplans').insertOne({
    validity: 1,
    validityType: 'month',
    price: 19.99,
    offerPrice: 19.99,
    tags: 'vip',
    isActive: true,
  });
  await conn.db.collection('admins').insertOne({
    name: 'Boss',
    email: 'boss@example.test',
    password: bcrypt.hashSync(PASSWORD, 10),
    isActive: true,
    sessionVersion: 0,
  });
});

after(async () => {
  await stopTestApiAndDropDb(child, conn);
});

function databaseReady(t) {
  if (conn && conn.readyState === 1) return true;
  // L99：自举模式下隔离库未就绪属于环境错误，必须失败，不得静默跳过断言。
  if (process.env.MARKET_REFUND_SELF_BOOT === '1') {
    throw new Error('MARKET_REFUND_SELF_BOOT=1 时隔离库连接未就绪');
  }
  t.skip('需要隔离库');
  return false;
}

function withAdapterEnv(adapter, scenario, fn) {
  const savedAdapter = process.env.PAYMENT_ADAPTER;
  const savedScenario = process.env.PAYMENT_STUB_REFUND_SCENARIO;
  process.env.PAYMENT_ADAPTER = adapter;
  if (scenario === undefined) delete process.env.PAYMENT_STUB_REFUND_SCENARIO;
  else process.env.PAYMENT_STUB_REFUND_SCENARIO = scenario;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (savedAdapter === undefined) delete process.env.PAYMENT_ADAPTER;
      else process.env.PAYMENT_ADAPTER = savedAdapter;
      if (savedScenario === undefined) delete process.env.PAYMENT_STUB_REFUND_SCENARIO;
      else process.env.PAYMENT_STUB_REFUND_SCENARIO = savedScenario;
    });
}

test('USD 部分退款：成功后按比例扣回金币；同键重放不重复扣', async (t) => {
  if (!databaseReady(t)) return;
  const user = await register(`l70-usd-${Date.now()}@example.test`);
  const base = (await userRow(user._id)).coins;
  const order = await makeOrder(user._id, { currencyCode: 'USD', amountMinor: 799 });
  order.paymentIntentId = 'pi_l70_usd_1';
  await conn.db.collection('orders').updateOne(
    { _id: order._id },
    { $set: { paymentIntentId: order.paymentIntentId } }
  );
  await markPaid(order);
  await seedCredit(order);
  assert.equal((await userRow(user._id)).coins, base + 110);

  const token = await adminLogin();
  const body = { orderId: String(order._id), amountMinor: 399, idempotencyKey: 'l70-usd-k1' };
  const first = await postFinance(token, '/refunds', body);
  assert.equal(first.status, 200, JSON.stringify(first.json));
  assert.equal(first.json.status, true);
  assert.equal(first.json.refund.status, 'succeeded');
  assert.match(first.json.refund.gatewayRefundId, /^re_sandbox_/);
  const clawback = Math.floor((110 * 399) / 799);
  assert.equal((await userRow(user._id)).coins, base + 110 - clawback); // 起始余额 + 110 - 比例扣回

  const replay = await postFinance(token, '/refunds', body);
  assert.equal(replay.json.duplicate, true);
  assert.equal((await userRow(user._id)).coins, base + 110 - clawback);

  const conflict = await postFinance(token, '/refunds', { ...body, amountMinor: 400 });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.json.status, false);
  assert.equal((await userRow(user._id)).coins, base + 110 - clawback);

  const exceed = await postFinance(token, '/refunds', {
    orderId: String(order._id),
    amountMinor: 401,
    idempotencyKey: 'l70-usd-k2',
  });
  assert.equal(exceed.status, 400);
  assert.match(exceed.json.message, /exceeds/);
  assert.equal((await userRow(user._id)).coins, base + 110 - clawback);
});

test('零小数币种退款：JPY/VND 主单位不乘 100，全额退后订单 refunded', async (t) => {
  if (!databaseReady(t)) return;
  const token = await adminLogin();
  const cases = [
    { currencyCode: 'JPY', major: 1000 },
    { currencyCode: 'VND', major: 21000 },
  ];
  for (const [index, item] of cases.entries()) {
    const user = await register(`l70-zero-${item.currencyCode}-${Date.now()}@example.test`);
    const order = await makeOrder(user, { currencyCode: item.currencyCode, amountMinor: item.major });
    order.paymentIntentId = `pi_l70_zero_${index}`;
    await conn.db.collection('orders').updateOne(
      { _id: order._id },
      { $set: { paymentIntentId: order.paymentIntentId, chargedAmountMinor: item.major, status: 'success' } }
    );
    const res = await postFinance(token, '/refunds', {
      orderId: String(order._id),
      amount: item.major,
      idempotencyKey: `l70-zero-${item.currencyCode}`,
    });
    assert.equal(res.status, 200, `${item.currencyCode}: ${JSON.stringify(res.json)}`);
    assert.equal(res.json.refund.amountMinor, item.major, `${item.currencyCode} 不应乘 100`);
    const fresh = await Order.findById(order._id).lean();
    assert.equal(fresh.status, 'refunded');
  }
});

test('VIP 全额退款：撤权并保留历史流水', async (t) => {
  if (!databaseReady(t)) return;
  const user = await register(`l70-vip-${Date.now()}@example.test`);
  const plan = await conn.db.collection('vipplans').findOne();
  const order = await makeOrder(user._id, { productType: 'vip', amountMinor: 1999 });
  order.paymentIntentId = 'pi_l70_vip_1';
  await conn.db.collection('orders').updateOne(
    { _id: order._id },
    { $set: { paymentIntentId: order.paymentIntentId } }
  );
  await markPaid(order);
  await grantVip({ userId: user._id, plan, paymentIntentId: order.paymentIntentId, order });
  assert.equal((await userRow(user._id)).isVip, true);

  const token = await adminLogin();
  const res = await postFinance(token, '/refunds', {
    orderId: String(order._id),
    amountMinor: 1999,
    idempotencyKey: 'l70-vip-k1',
  });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.refund.status, 'succeeded');
  const after = await userRow(user._id);
  assert.equal(after.isVip, false);
  assert.equal(after.plan, '');
  const histories = await conn.db
    .collection('paymenthistories')
    .countDocuments({ user: oid(user._id), planType: 'vip' });
  assert.ok(histories >= 1, '历史流水必须保留');
});

test('并发累计上限：两笔超额部分退款只有一笔成功，总预留不超过订单金额', async (t) => {
  if (!databaseReady(t)) return;
  await withAdapterEnv('sandbox', undefined, async () => {
    const user = await register(`l70-concurrent-${Date.now()}@example.test`);
    const order = await makeOrder(user._id, {
      currencyCode: 'USD',
      amountMinor: 799,
      benefits: { coin: 100, bonusCoin: 10 },
    });
    order.paymentIntentId = 'pi_l70_concurrent';
    await conn.db.collection('orders').updateOne(
      { _id: order._id },
      { $set: { paymentIntentId: order.paymentIntentId, status: 'success', chargedAmountMinor: 799 } }
    );

    const results = await Promise.allSettled([
      reconcile.applyRefund({ order, amountMinor: 500, idempotencyKey: 'l70-c-1', operator: 't' }),
      reconcile.applyRefund({ order, amountMinor: 500, idempotencyKey: 'l70-c-2', operator: 't' }),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1, '并发下仅一笔可占用额度');
    assert.equal(rejected.length, 1);
    assert.match(String(rejected[0].reason.message), /exceeds/);

    const fresh = await Order.findById(order._id).lean();
    const totals = await reconcile.refundableAmount(fresh);
    assert.ok(totals.refundedMinor + totals.inflightMinor <= totals.grossMinor);
    assert.ok([0, 500].includes(fresh.refundReservedMinor));
    const records = await RefundRecord.find({ paymentIntentId: 'pi_l70_concurrent' }).lean();
    assert.equal(records.length, 1, '失败尝试不得留台账占用额度');
  });
});

test('网关失败：不扣权益、释放预留；原幂等键重试后成功并只扣一次', async (t) => {
  if (!databaseReady(t)) return;
  await withAdapterEnv('stub', 'failed_once', async () => {
    const user = await register(`l70-failretry-${Date.now()}@example.test`);
    const order = await makeOrder(user._id, {
      currencyCode: 'USD',
      amountMinor: 799,
      benefits: { coin: 100, bonusCoin: 10 },
    });
    order.paymentIntentId = 'pi_l70_failretry';
    await conn.db.collection('orders').updateOne(
      { _id: order._id },
      { $set: { paymentIntentId: order.paymentIntentId, status: 'success', chargedAmountMinor: 799 } }
    );
    await seedCredit(order);

    await assert.rejects(
      reconcile.applyRefund({ order, amountMinor: 799, idempotencyKey: 'l70-fail-k1', operator: 't' }),
      (err) => Number(err.statusCode) === 400 && /declined/i.test(err.message)
    );
    let record = await RefundRecord.findOne({ idempotencyKey: 'l70-fail-k1' }).lean();
    assert.equal(record.status, 'failed');
    assert.ok(record.attempts >= 1);
    let fresh = await Order.findById(order._id).lean();
    assert.equal(fresh.refundReservedMinor, 0, '失败必须释放在途预留');

    const retried = await reconcile.retryRefund({ record, operator: 't' });
    assert.equal(retried.refund.status, 'succeeded');
    record = await RefundRecord.findOne({ idempotencyKey: 'l70-fail-k1' }).lean();
    assert.equal(record.status, 'succeeded');
    fresh = await Order.findById(order._id).lean();
    const totals = await reconcile.refundableAmount(fresh);
    assert.equal(totals.refundedMinor, 799);
    assert.equal(totals.inflightMinor, 0);
    const debits = await conn.db
      .collection('coinhistories')
      .countDocuments({ bizKey: 'refund-coin:pi_l70_failretry:l70-fail-k1' });
    assert.equal(debits, 1, '重试不得重复扣回');
  });
});

test('后台重试失败退款时保存本次原因，成功后的重放不改写原因', async (t) => {
  if (!databaseReady(t)) return;
  const token = await adminLogin();
  const user = await register(`l70-retry-reason-${Date.now()}@example.test`);
  const order = await makeOrder(user._id);
  order.paymentIntentId = 'pi_l70_retry_reason';
  await conn.db.collection('orders').updateOne(
    { _id: order._id },
    { $set: { paymentIntentId: order.paymentIntentId, status: 'success', chargedAmountMinor: 799 } }
  );
  const record = await RefundRecord.create({
    orderId: order._id, userId: user._id, paymentIntentId: order.paymentIntentId, currencyCode: 'USD',
    amountMinor: 100, status: 'failed', idempotencyKey: 'l70-retry-reason', reason: 'original',
  });
  const path = `/refunds/${record._id}/retry`;
  const result = await postFinance(token, path, { reason: 'approved retry' });
  assert.equal(result.status, 200);
  assert.equal(result.json.refund.status, 'succeeded');
  assert.equal(result.json.refund.reason, 'approved retry');
  const replay = await postFinance(token, path, { reason: 'duplicate' });
  assert.equal(replay.json.duplicate, true);
  assert.equal((await RefundRecord.findById(record._id)).reason, 'approved retry');
});

test('网关处理中：本地台账不自行代表实退（不扣权益、占额度）', async (t) => {
  if (!databaseReady(t)) return;
  await withAdapterEnv('stub', 'pending', async () => {
    const user = await register(`l70-processing-${Date.now()}@example.test`);
    const order = await makeOrder(user._id, {
      currencyCode: 'USD',
      amountMinor: 799,
      benefits: { coin: 100, bonusCoin: 10 },
    });
    order.paymentIntentId = 'pi_l70_processing';
    await conn.db.collection('orders').updateOne(
      { _id: order._id },
      { $set: { paymentIntentId: order.paymentIntentId, status: 'success', chargedAmountMinor: 799 } }
    );
    await seedCredit(order);

    const result = await reconcile.applyRefund({
      order,
      amountMinor: 300,
      idempotencyKey: 'l70-proc-k1',
      operator: 't',
    });
    assert.equal(result.refundStatus, 'processing');
    const record = await RefundRecord.findOne({ idempotencyKey: 'l70-proc-k1' }).lean();
    assert.equal(record.status, 'processing');
    const fresh = await Order.findById(order._id).lean();
    const totals = await reconcile.refundableAmount(fresh);
    assert.equal(totals.refundedMinor, 0, '处理中不得计入实退');
    assert.equal(totals.inflightMinor, 300);
    assert.equal(totals.remainingMinor, 499);
    assert.equal(fresh.refundReservedMinor, 300);
    const clawbacks = await conn.db
      .collection('coinhistories')
      .countDocuments({ bizKey: 'refund-coin:pi_l70_processing:l70-proc-k1' });
    assert.equal(clawbacks, 0, '处理中不得扣回权益');
  });
});

async function interruptedPayment(status, tag = status) {
  const user = await register(`l70-stale-${tag}-${Date.now()}@example.test`);
  const base = (await userRow(user._id)).coins;
  const order = await makeOrder(user._id, {
    currencyCode: 'USD',
    amountMinor: 799,
    benefits: { coin: 200, bonusCoin: 0 },
  });
  order.paymentIntentId = `pi_l70_stale_${tag}`;
  await conn.db.collection('orders').updateOne(
    { _id: order._id },
    { $set: { paymentIntentId: order.paymentIntentId } }
  );
  const event = {
    id: `evt_l70_stale_${tag}`,
    object: 'event',
    type: 'payment_intent.succeeded',
    data: {
      object: {
        id: order.paymentIntentId,
        object: 'payment_intent',
        amount: 799,
        currency: 'usd',
        status: 'succeeded',
        metadata: { orderId: String(order._id) },
      },
    },
  };
  await conn.db.collection('paymentevents').insertOne({
    provider: 'stripe',
    eventId: event.id,
    type: event.type,
    status,
    paymentIntentId: order.paymentIntentId,
    orderId: String(order._id),
    attempts: 1,
    lastError: 'worker restarted',
    payload: event,
    createdAt: new Date(Date.now() - 120000),
    updatedAt: new Date(Date.now() - 120000),
  });
  return { user, order, base, event };
}

test('中断恢复：陈旧 pending 支付事件只发放一次，并使用下单时权益快照', async (t) => {
  if (!databaseReady(t)) return;
  const { user, order, base, event } = await interruptedPayment('pending');
  const first = await recoverStalePaymentEvents({ olderThanMs: 60000, limit: 10 });
  assert.equal(first.scanned, 1);
  assert.equal(first.recovered, 1);
  assert.equal((await userRow(user._id)).coins - base, 200, '必须使用订单锁定的 200 金币快照');
  const fresh = await Order.findById(order._id).lean();
  assert.equal(fresh.status, 'success');
  const eventRow = await conn.db.collection('paymentevents').findOne({ eventId: event.id });
  assert.equal(eventRow.status, 'processed');

  const second = await recoverStalePaymentEvents({ olderThanMs: 60000, limit: 10 });
  assert.equal(second.scanned, 0);
  assert.equal((await userRow(user._id)).coins - base, 200, '恢复重放不得二次发放');

  // 同一事件再走正常 webhook 入口也只是幂等读既有结果。
  const replay = await handlePaymentEvent(event);
  assert.equal(replay.duplicate, true);
  assert.equal((await userRow(user._id)).coins - base, 200);
});

test('再次中断：只接管超时的 processing 事件，并发恢复只有一方发放', async (t) => {
  if (!databaseReady(t)) return;
  const { user, event, base } = await interruptedPayment('processing');
  const events = conn.db.collection('paymentevents');
  const previous = await events.findOne({ eventId: event.id });
  const activeId = 'evt_l70_active';
  await events.insertOne({
    eventId: activeId, status: 'processing', attempts: 1, updatedAt: new Date(),
  });
  const results = await Promise.all([recoverStalePaymentEvents(), recoverStalePaymentEvents()]);
  assert.equal(results[0].recovered + results[1].recovered, 1);
  assert.equal((await userRow(user._id)).coins - base, 200);
  const settled = await events.findOne({ eventId: event.id });
  assert.equal(settled.status, 'processed');
  assert.equal(settled.attempts, 2);
  const active = await events.findOne({ eventId: activeId });
  assert.equal(active.status, 'processing');
  assert.equal(active.attempts, 1);

  // 旧任务在接管完成后才报错，不能覆盖新一轮的结果。
  t.mock.method(Order, 'findOne', () => ({
    lean: async () => { throw new Error('previous read timed out'); },
  }), { times: 1 });
  await assert.rejects(handlePaymentEvent(event, { replayRecord: previous }), /previous read timed out/);
  assert.equal((await events.findOne({ eventId: event.id })).status, 'processed');
});

test('恢复在查单过程中被接管，旧任务不能发放权益、改订单或计入成功数', async (t) => {
  if (!databaseReady(t)) return;
  const { user, order, event, base } = await interruptedPayment('processing', 'superseded');
  const events = conn.db.collection('paymentevents');
  const findOrder = Order.findOne.bind(Order);
  t.mock.method(Order, 'findOne', (filter) => ({
    lean: async () => {
      // 模拟本轮查询仍在等待时，另一轮已接管同一个事件。
      await events.updateOne({ eventId: event.id }, { $inc: { attempts: 1 }, $set: { updatedAt: new Date() } });
      return findOrder(filter).lean();
    },
  }), { times: 1 });
  const result = await recoverStalePaymentEvents();
  assert.equal(result.scanned, 1);
  assert.equal(result.recovered, 0);
  assert.equal(result.results[0].reason, 'already-claimed');
  const current = await events.findOne({ eventId: event.id });
  assert.equal(current.status, 'processing');
  assert.equal((await userRow(user._id)).coins, base, '旧任务不得提前发币');
  assert.equal((await Order.findById(order._id).lean()).status, 'pending');
  const payments = conn.db.collection('paymenthistories');
  assert.equal(await payments.countDocuments({ uniqueId: order.paymentIntentId }), 0);

  // 接管者仍可使用同一事件完整履约。
  const settled = await handlePaymentEvent(event, { replayRecord: current });
  assert.equal(settled.status, 'processed');
  assert.equal((await userRow(user._id)).coins - base, 200);
  assert.equal((await Order.findById(order._id).lean()).status, 'success');
  assert.equal(await payments.countDocuments({ uniqueId: order.paymentIntentId }), 1);
});

test('失败事件并发重投时只有一个处理者，重试次数只增加一次', async (t) => {
  if (!databaseReady(t)) return;
  const { user, event, base } = await interruptedPayment('failed');
  const results = await Promise.all([handlePaymentEvent(event), handlePaymentEvent(event)]);
  assert.equal(results.filter((r) => r.duplicate).length, 1);
  assert.equal((await userRow(user._id)).coins - base, 200);
  const settled = await conn.db.collection('paymentevents').findOne({ eventId: event.id });
  assert.equal(settled.status, 'processed');
  assert.equal(settled.attempts, 2);
});

test('在途退款刷新：网关推进到成功才反权益；仍处理中保持台账', async (t) => {
  if (!databaseReady(t)) return;
  await withAdapterEnv('stub', 'pending', async () => {
    const user = await register(`l70-refresh-${Date.now()}@example.test`);
    const userId = user._id;
    const base = (await userRow(userId)).coins;
    const order = await makeOrder(userId, {
      currencyCode: 'USD',
      amountMinor: 799,
      benefits: { coin: 100, bonusCoin: 10 },
    });
    order.paymentIntentId = 'pi_l70_refresh';
    await conn.db.collection('orders').updateOne(
      { _id: order._id },
      { $set: { paymentIntentId: order.paymentIntentId, status: 'success', chargedAmountMinor: 799 } }
    );
    await seedCredit(order);

    const pending = await reconcile.applyRefund({
      order,
      amountMinor: 300,
      idempotencyKey: 'l70-refresh-k1',
      operator: 't',
    });
    assert.equal(pending.refundStatus, 'processing');
    let record = await RefundRecord.findOne({ idempotencyKey: 'l70-refresh-k1' }).lean();
    assert.ok(record.gatewayRefundId, '受理中必须记录网关退款号');

    // 网关仍处理中：刷新不反权益、不计实退。
    process.env.PAYMENT_STUB_REFUND_SCENARIO = 'processing';
    const still = await reconcile.refreshRefund({ record });
    assert.equal(still.refundStatus, 'processing');
    assert.equal((await userRow(userId)).coins, base + 110);

    // 网关推进到成功：刷新后按真实结果反权益并计入实退，再次刷新幂等。
    process.env.PAYMENT_STUB_REFUND_SCENARIO = 'succeeded';
    const settled = await reconcile.refreshRefund({ record });
    assert.equal(settled.refundStatus, 'succeeded');
    record = await RefundRecord.findOne({ idempotencyKey: 'l70-refresh-k1' }).lean();
    assert.equal(record.status, 'succeeded');
    assert.equal(record.benefitReversed, 'coin');
    const fresh = await Order.findById(order._id).lean();
    const totals = await reconcile.refundableAmount(fresh);
    assert.equal(totals.refundedMinor, 300);
    assert.equal(totals.inflightMinor, 0);
    const clawback = Math.floor((110 * 300) / 799);
    assert.equal((await userRow(userId)).coins, base + 110 - clawback); // 起始余额 + 110 - 比例扣回

    const again = await reconcile.refreshRefund({ record });
    assert.equal(again.duplicate, true);
    assert.equal((await userRow(userId)).coins, base + 110 - clawback);
  });
});
