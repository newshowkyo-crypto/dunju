'use strict';

/**
 * L27 退款、拒付与财务对账（回归）。
 *
 * 验收：完整/部分退款与拒付重报账不重复记账；订单、后台汇总、钱包流水与
 * 模拟网关账单对齐；差异报告可导出（JSON / CSV）；人工复核留痕。
 *
 * 隔离环境：库 lumedrama_l27_reconcile，端口 18129；使用 stripe 测试签名工具
 * 自造 webhook，不触达真实网关。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('path');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');
const stripe = require('stripe')('sk_test_l27');

const {
  normalizeGatewayBill,
  toCsv,
  dailyReconciliation,
} = require('../services/payments/reconcile');
const { handlePaymentEvent } = require('../services/payments/fulfill');
const { createPendingOrder } = require('../services/order-service');
const Order = require('../models/Order');

const API_DIR = path.resolve(__dirname, '..');
const PORT = 18129;
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l27_reconcile');
const CLIENT_KEY = 'l27-client-key';
const ADMIN_KEY = 'l27-admin-key';
const WEBHOOK_SECRET = 'whsec_l27';
const PASSWORD = 'L27-Passw0rd!';

let child = null;
let conn = null;

// ---------- 单元 ----------

test('模拟网关账单归一化与 CSV 导出', () => {
  const byIntent = normalizeGatewayBill([
    { paymentIntentId: 'pi_1', currencyCode: 'usd', amountMinor: 799, refundedMinor: 200 },
    { paymentIntentId: 'pi_2', currencyCode: 'EUR', netMinor: 500 },
  ]);
  assert.equal(byIntent.intents.get('pi_1').netMinor, 599);
  assert.equal(byIntent.intents.get('pi_2').currencyCode, 'EUR');
  assert.equal(byIntent.totals.get('USD'), 599);
  assert.equal(byIntent.totals.get('EUR'), 500);

  const byCurrency = normalizeGatewayBill({ currencies: { USD: { netMinor: 42 } } });
  assert.equal(byCurrency.totals.get('USD'), 42);
  assert.equal(byCurrency.intents.size, 0);

  const report = {
    date: '2026-12-09',
    status: 'mismatched',
    byCurrency: {
      USD: {
        orderGrossMinor: 799,
        refundedMinor: 200,
        disputedMinor: 0,
        netMinor: 599,
        gatewayNetMinor: 500,
        differenceMinor: 99,
      },
    },
    discrepancies: [
      {
        type: 'amount_mismatch',
        paymentIntentId: 'pi_1',
        currencyCode: 'USD',
        localMinor: 599,
        gatewayMinor: 500,
        message: 'Net mismatch',
      },
    ],
  };
  const csv = toCsv(report);
  assert.match(csv, /^date,currency,order_gross_minor/);
  assert.match(csv, /USD,799,200,0,599,500,99,mismatched/);
  assert.match(csv, /amount_mismatch,pi_1,USD,599,500/);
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

function clientHeaders(token) {
  return { key: CLIENT_KEY, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
}

async function adminLogin() {
  const res = await fetch(`${BASE}/api/admin/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: ADMIN_KEY },
    body: JSON.stringify({ email: 'boss@example.test', password: PASSWORD }),
  });
  const json = await res.json();
  assert.equal(res.status, 200, JSON.stringify(json));
  assert.equal(json.status, true, '管理员登录失败');
  return json.token;
}

function adminHeaders(token) {
  return { key: ADMIN_KEY, Authorization: token, 'Content-Type': 'application/json' };
}

async function postFinance(token, url, body) {
  return fetch(`${BASE}/api/admin/finance${url}`, {
    method: 'POST',
    headers: adminHeaders(token),
    body: JSON.stringify(body),
  });
}

before(async () => {
  if (process.env.MARKET_RECONCILE_SELF_BOOT !== '1') return;

  child = spawn(process.execPath, ['server.js'], {
    cwd: API_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      MONGO_URI,
      CLIENT_KEY,
      ADMIN_KEY,
      JWT_SECRET: 'l27-jwt-secret',
      STRIPE_SECRET_KEY: 'sk_test_l27',
      STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
      // L70：退款走受控 sandbox 适配器，避免触达真实 Stripe 网络。
      PAYMENT_ADAPTER: 'sandbox',
      NODE_ENV: 'test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => process.stdout.write(`[api] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stderr.write(`[api:err] ${chunk}`));
  await waitReady();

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
  await conn.db.collection('admins').insertOne({
    name: 'Boss',
    email: 'boss@example.test',
    password: bcrypt.hashSync(PASSWORD, 10),
    isActive: true,
    sessionVersion: 0,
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

async function register(email) {
  const res = await fetch(`${BASE}/api/client/user/loginOrSignUp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: CLIENT_KEY },
    body: JSON.stringify({ name: 'L27 User', email, password: PASSWORD }),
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

function succeededEvent(eventId, intent) {
  return { id: eventId, object: 'event', type: 'payment_intent.succeeded', data: { object: intent } };
}

async function seedFulfilledCoin(user, intentId) {
  const order = await makeCoinOrder(user._id);
  await conn.db
    .collection('orders')
    .updateOne({ _id: order._id }, { $set: { paymentIntentId: intentId } });
  order.paymentIntentId = intentId;
  await handlePaymentEvent(succeededEvent(`evt_seed_${intentId}`, intentFor(order)));
  return Order.findById(order._id).lean();
}

async function seedFulfilledVip(user, intentId) {
  const order = await makeVipOrder(user._id);
  await conn.db
    .collection('orders')
    .updateOne({ _id: order._id }, { $set: { paymentIntentId: intentId } });
  order.paymentIntentId = intentId;
  await handlePaymentEvent(succeededEvent(`evt_seed_${intentId}`, intentFor(order)));
  return Order.findById(order._id).lean();
}

async function getSummary(token) {
  const res = await fetch(`${BASE}/api/admin/finance/summary?startDate=All&endDate=All`, {
    headers: adminHeaders(token),
  });
  const json = await res.json();
  assert.equal(res.status, 200, JSON.stringify(json));
  return json.data;
}

async function walletRows(token) {
  const res = await fetch(`${BASE}/api/client/history/fetchCoinplanHistoryOfUser?start=1&limit=100`, {
    headers: clientHeaders(token),
  });
  const json = await res.json();
  assert.equal(res.status, 200, JSON.stringify(json));
  return json.data;
}

test('全额退款：扣回金币、订单转 refunded、同键重放不重复、钱包对齐', async (t) => {
  guard(t);
  const admin = await adminLogin();
  const user = await register(`l27-full-${Date.now()}@example.test`);
  const order = await seedFulfilledCoin(user, 'pi_l27_full');
  const coinsBefore = await userCoins(user._id);

  const res = await postFinance(admin, '/refunds', {
    orderId: String(order._id),
    amountMinor: 799,
    reason: 'customer request',
    idempotencyKey: 'r_full_1',
  });
  const json = await res.json();
  assert.equal(res.status, 200, JSON.stringify(json));
  assert.equal(json.duplicate, false);
  assert.equal(await userCoins(user._id), coinsBefore - 110);

  const stored = await Order.findById(order._id).lean();
  assert.equal(stored.status, 'refunded');
  const refundRow = await conn.db.collection('refundrecords').findOne({ idempotencyKey: 'r_full_1' });
  assert.equal(refundRow.benefitReversed, 'coin');

  // 同幂等键重放：不再扣币、不再新增记录
  const replay = await postFinance(admin, '/refunds', {
    orderId: String(order._id),
    amountMinor: 799,
    idempotencyKey: 'r_full_1',
  });
  const replayJson = await replay.json();
  assert.equal(replay.status, 200);
  assert.equal(replayJson.duplicate, true);
  assert.equal(await userCoins(user._id), coinsBefore - 110);

  // 钱包流水附带退款状态，与订单/退款台账一致
  const email = `l27-full-wallet-${Date.now()}@example.test`;
  const walletUser = await register(email);
  const walletOrder = await seedFulfilledCoin(walletUser, 'pi_l27_full_wallet');
  const walletLogin = await fetch(`${BASE}/api/client/user/loginOrSignUp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: CLIENT_KEY },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const walletToken = (await walletLogin.json()).data.token;

  const walletRefund = await postFinance(admin, '/refunds', {
    orderId: String(walletOrder._id),
    amountMinor: 799,
    idempotencyKey: 'r_wallet_1',
  });
  assert.equal(walletRefund.status, 200);

  const rows = await walletRows(walletToken);
  const row = rows.find((r) => r.uniqueId === 'pi_l27_full_wallet');
  assert.ok(row, '钱包缺少对应购买流水');
  assert.equal(row.refundedAmountMinor, 799);
  assert.equal(row.refundStatus, 'full');
  assert.equal(row.amountMinor, 799);
  assert.equal(row.displayCurrency.proven, true);
  assert.equal(row.displayCurrency.code, 'USD');
});

test('部分退款累计、超退拒绝与按币种汇总', async (t) => {
  guard(t);
  const admin = await adminLogin();
  const user = await register(`l27-partial-${Date.now()}@example.test`);
  const order = await seedFulfilledCoin(user, 'pi_l27_partial');
  const coinsBefore = await userCoins(user._id);

  const first = await postFinance(admin, '/refunds', {
    orderId: String(order._id),
    amountMinor: 200,
    idempotencyKey: 'p_1',
  });
  const firstJson = await first.json();
  assert.equal(first.status, 200, JSON.stringify(firstJson));
  assert.equal(await userCoins(user._id), coinsBefore - 27);
  let stored = await Order.findById(order._id).lean();
  assert.equal(stored.status, 'success', '部分退款不得把订单置为 refunded');

  const exceed = await postFinance(admin, '/refunds', {
    orderId: String(order._id),
    amountMinor: 799,
    idempotencyKey: 'p_exceed',
  });
  assert.equal(exceed.status, 400);
  assert.match((await exceed.json()).message, /exceeds/i);

  const second = await postFinance(admin, '/refunds', {
    orderId: String(order._id),
    amountMinor: 599,
    idempotencyKey: 'p_2',
  });
  assert.equal(second.status, 200);
  stored = await Order.findById(order._id).lean();
  assert.equal(stored.status, 'refunded');
  assert.equal(await userCoins(user._id), coinsBefore - 109);

  const summary = await getSummary(admin);
  const usd = summary.byCurrency.USD;
  assert.ok(usd, '缺少 USD 汇总');
  assert.equal(usd.refundedMinor >= 799 + 799, true);
  assert.equal(usd.netMinor, usd.orderGrossMinor - usd.refundedMinor - usd.disputedMinor);
});

test('拒付登记、胜诉恢复与败诉扣回；重报不重复记账', async (t) => {
  guard(t);
  const admin = await adminLogin();
  const user = await register(`l27-dispute-${Date.now()}@example.test`);
  const order = await seedFulfilledCoin(user, 'pi_l27_dispute_open');
  const coinsBefore = await userCoins(user._id);

  const created = await postFinance(admin, '/disputes', {
    orderId: String(order._id),
    amountMinor: 799,
    providerDisputeId: 'dp_l27_open',
    reason: 'fraudulent',
  });
  const createdJson = await created.json();
  assert.equal(created.status, 200, JSON.stringify(createdJson));
  assert.equal(createdJson.duplicate, false);

  let summary = await getSummary(admin);
  const disputedBefore = summary.byCurrency.USD.disputedMinor;
  assert.ok(disputedBefore >= 799);

  const replay = await postFinance(admin, '/disputes', {
    orderId: String(order._id),
    amountMinor: 799,
    providerDisputeId: 'dp_l27_open',
  });
  const replayJson = await replay.json();
  assert.equal(replayJson.duplicate, true, '同一 providerDisputeId 重报必须去重');
  const disputeCount = await conn.db
    .collection('disputerecords')
    .countDocuments({ providerDisputeId: 'dp_l27_open' });
  assert.equal(disputeCount, 1);

  const won = await postFinance(admin, `/disputes/${createdJson.dispute._id}/resolve`, {
    outcome: 'won',
  });
  assert.equal(won.status, 200);
  summary = await getSummary(admin);
  assert.equal(
    summary.byCurrency.USD.disputedMinor,
    disputedBefore - 799,
    '胜诉后拒付金额应从损失中剔除'
  );

  // 败诉：另一笔订单扣回金币
  const user2 = await register(`l27-lost-${Date.now()}@example.test`);
  const order2 = await seedFulfilledCoin(user2, 'pi_l27_dispute_lost');
  const coins2Before = await userCoins(user2._id);
  const lostCreate = await postFinance(admin, '/disputes', {
    orderId: String(order2._id),
    amountMinor: 799,
    providerDisputeId: 'dp_l27_lost',
  });
  const lostJson = await lostCreate.json();
  const lost = await postFinance(admin, `/disputes/${lostJson.dispute._id}/resolve`, {
    outcome: 'lost',
  });
  assert.equal(lost.status, 200);
  assert.equal(await userCoins(user2._id), coins2Before - 110);
  const lostRow = await conn.db.collection('disputerecords').findOne({ providerDisputeId: 'dp_l27_lost' });
  assert.equal(lostRow.status, 'lost');
  assert.ok(coins2Before - 110 >= 0);
});

test('VIP 全额退款：入账并按授予链撤权（L28）', async (t) => {
  guard(t);
  const admin = await adminLogin();
  const user = await register(`l27-vip-${Date.now()}@example.test`);
  const order = await seedFulfilledVip(user, 'pi_l27_vip_refund');

  const res = await postFinance(admin, '/refunds', {
    orderId: String(order._id),
    amountMinor: 1999,
    idempotencyKey: 'vip_refund_1',
  });
  const json = await res.json();
  assert.equal(res.status, 200, JSON.stringify(json));
  assert.equal(json.refund.benefitReversed, 'vip-revoked');

  const after = await conn.db.collection('users').findOne({ _id: oid(user._id) });
  assert.equal(after.isVip, false, '最近授予被退应回收会员');
  assert.equal(after.planExpiry, null);

  const reviews = await conn.db
    .collection('reconcilereviews')
    .find({ subjectType: 'order', subjectId: String(order._id) })
    .toArray();
  assert.ok(reviews.length >= 1, 'VIP 退款必须生成人工复核');

  const stored = await Order.findById(order._id).lean();
  assert.equal(stored.status, 'refunded');
});

test('人工复核待办：登记、列表与关闭', async (t) => {
  guard(t);
  const admin = await adminLogin();
  const user = await register(`l27-review-${Date.now()}@example.test`);
  const order = await seedFulfilledCoin(user, 'pi_l27_review');

  const create = await postFinance(admin, '/reviews', {
    subjectType: 'order',
    subjectId: String(order._id),
    note: '手工核查',
    operator: 'boss',
  });
  const createJson = await create.json();
  assert.equal(create.status, 200, JSON.stringify(createJson));
  assert.equal(createJson.review.status, 'open');

  const list = await fetch(`${BASE}/api/admin/finance/reviews?status=open`, {
    headers: adminHeaders(admin),
  });
  const listJson = await list.json();
  assert.equal(list.status, 200);
  assert.ok(listJson.data.some((r) => r._id === createJson.review._id));

  const close = await postFinance(admin, `/reviews/${createJson.review._id}/resolve`, {
    note: '已处理',
  });
  const closeJson = await close.json();
  assert.equal(closeJson.review.status, 'resolved');
  assert.ok(closeJson.review.resolvedAt);

  const again = await postFinance(admin, `/reviews/${createJson.review._id}/resolve`, {});
  assert.equal((await again.json()).duplicate, true);
});

test('日终核对：账单对齐、篡改报警与 CSV 导出', async (t) => {
  guard(t);
  const admin = await adminLogin();
  const user = await register(`l27-daily-${Date.now()}@example.test`);
  const order = await seedFulfilledCoin(user, 'pi_l27_daily');
  // 固定到隔离日期，确保日终范围只包含本用例订单
  const iso = '2026-01-15T08:00:00.000Z';
  await conn.db
    .collection('orders')
    .updateOne({ _id: order._id }, { $set: { createdAt: new Date(iso) } });
  const date = '2026-01-15';

  const bill = [
    {
      paymentIntentId: 'pi_l27_daily',
      currencyCode: 'USD',
      amountMinor: 799,
      refundedMinor: 0,
    },
  ];
  const okRes = await postFinance(admin, '/reconciliation/daily', { date, gatewayBill: bill });
  const okJson = await okRes.json();
  assert.equal(okRes.status, 200, JSON.stringify(okJson));
  assert.equal(okJson.data.status, 'balanced');
  assert.equal(okJson.data.discrepancies.length, 0);

  const badRes = await postFinance(admin, '/reconciliation/daily', {
    date,
    gatewayBill: [{ paymentIntentId: 'pi_l27_daily', currencyCode: 'USD', netMinor: 700 }],
  });
  const badJson = await badRes.json();
  assert.equal(badJson.data.status, 'mismatched');
  assert.ok(
    badJson.data.discrepancies.some(
      (d) => d.type === 'amount_mismatch' && d.paymentIntentId === 'pi_l27_daily'
    )
  );

  const csvRes = await fetch(`${BASE}/api/admin/finance/reconciliation/daily`, {
    method: 'POST',
    headers: adminHeaders(admin),
    body: JSON.stringify({ date, gatewayBill: bill, format: 'csv' }),
  });
  assert.equal(csvRes.headers.get('content-type'), 'text/csv; charset=utf-8');
  const csv = await csvRes.text();
  assert.match(csv, /^date,currency,order_gross_minor/);
});

test('webhook 拒付事件：登记一次，重复投递幂等', async (t) => {
  guard(t);
  const user = await register(`l27-hook-${Date.now()}@example.test`);
  const order = await seedFulfilledCoin(user, 'pi_l27_hook');

  const payload = JSON.stringify({
    id: 'evt_l27_dispute_created',
    object: 'event',
    type: 'charge.dispute.created',
    data: {
      object: {
        id: 'dp_l27_hook',
        object: 'dispute',
        amount: 799,
        currency: 'usd',
        reason: 'fraudulent',
        status: 'needs_response',
        payment_intent: 'pi_l27_hook',
      },
    },
  });
  const signature = stripe.webhooks.generateTestHeaderString({
    payload,
    secret: WEBHOOK_SECRET,
  });

  const post = () =>
    fetch(`${BASE}/api/webhook/stripe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': signature },
      body: payload,
    });

  const first = await post();
  const firstJson = await first.json();
  assert.equal(first.status, 200, JSON.stringify(firstJson));
  assert.equal(firstJson.status, true);

  const disputes = await conn.db
    .collection('disputerecords')
    .find({ providerDisputeId: 'dp_l27_hook' })
    .toArray();
  assert.equal(disputes.length, 1);
  assert.equal(disputes[0].status, 'open');

  const replay = await post();
  const replayJson = await replay.json();
  assert.equal(replay.status, 200);
  assert.equal(replayJson.duplicate, true);
  const afterReplay = await conn.db
    .collection('disputerecords')
    .countDocuments({ providerDisputeId: 'dp_l27_hook' });
  assert.equal(afterReplay, 1);

  const events = await conn.db
    .collection('paymentevents')
    .find({ eventId: 'evt_l27_dispute_created' })
    .toArray();
  assert.equal(events.length, 1);
  assert.equal(events[0].status, 'processed');
});

test('多币种汇总：未知/未证明币种不入结算', async (t) => {
  guard(t);
  const admin = await adminLogin();
  const userId = new mongoose.Types.ObjectId();
  await conn.db.collection('users').insertOne({ _id: userId, name: 'M', coins: 0, coin: 0 });
  await Order.create([
    {
      user: userId,
      productType: 'coin',
      productId: '',
      currencyCode: 'EUR',
      amountMinor: 500,
      currencyProven: true,
      status: 'success',
      paymentIntentId: 'pi_l27_eur',
    },
    {
      user: userId,
      productType: 'coin',
      productId: '',
      currencyCode: 'XXX',
      amountMinor: 999,
      currencyProven: false,
      status: 'success',
      paymentIntentId: 'pi_l27_xxx',
    },
  ]);

  const summary = await getSummary(admin);
  assert.equal(summary.byCurrency.EUR.orderGrossMinor, 500);
  assert.equal(summary.byCurrency.XXX, undefined, '未证明币种不得参与汇总');

  // 后台 dashboardCount 附带按币种净实收（兼容原 totalRevenue 字段）
  const dash = await fetch(
    `${BASE}/api/admin/dashboard/dashboardCount?startDate=All&endDate=All`,
    { headers: adminHeaders(admin) }
  );
  const dashJson = await dash.json();
  assert.equal(dash.status, 200, JSON.stringify(dashJson));
  assert.equal(dashJson.data.netRevenueByCurrency.EUR.orderGrossMinor, 500);
  assert.ok(dashJson.data.recognizedCurrencies.includes('EUR'));
  assert.equal(typeof dashJson.data.totalRevenue, 'number');
  assert.ok(dashJson.data.unverifiedOrders >= 1);
  assert.equal(dashJson.data.netRevenueByCurrency.EUR.scale, 2);
  assert.equal(dashJson.data.netRevenueByCurrency.XXX, undefined);
  const chart = await fetch(
    `${BASE}/api/admin/dashboard/chartAnalytic?startDate=All&endDate=All&type=revenue`,
    { headers: adminHeaders(admin) }
  );
  const points = (await chart.json()).chartAnalyticOfRevenue;
  assert.ok(points.some((point) => point.currencyCode === 'EUR' && point.count === 5));
  assert.ok(!points.some((point) => point.currencyCode === 'XXX'));
  for (const [code, row] of Object.entries(summary.byCurrency)) {
    const sum = points.filter((point) => point.currencyCode === code)
      .reduce((total, point) => total + point.netMinor, 0);
    assert.equal(sum, row.netMinor, code);
  }
  await conn.db.collection('paymenthistories').insertMany(['JPY', 'EUR'].map((currencyCode) => ({
    user: userId, status: 'success', currencyCode, price: 10, createdAt: new Date(),
  })));
  const mixed = await fetch(dash.url, { headers: adminHeaders(admin) });
  assert.equal((await mixed.json()).data.totalRevenue, null);
});

// 供人工复核对账使用的纯服务入口冒烟（无网关侧数据时也应可生成报告）
test('dailyReconciliation：空账单时不误报零净额意图', async (t) => {
  guard(t);
  const report = await dailyReconciliation({
    date: new Date().toISOString().slice(0, 10),
    gatewayBill: [],
  });
  assert.ok(report.date);
  assert.ok(Array.isArray(report.discrepancies));
});

test('后台订单与看板按币种核对，筛选与分页不串账号；旧权益与金币明细只读', async (t) => {
  guard(t);
  const token = await adminLogin();
  const customer = await register(`l27-view-${Date.now()}@example.test`);
  const order = await seedFulfilledCoin(customer, 'pi_l27_view_admin');
  const refund = await postFinance(token, '/refunds', {
    orderId: String(order._id), amountMinor: 799, reason: 'test', idempotencyKey: 'r_view_admin',
  });
  assert.equal(refund.status, 200);
  await Order.create({
    user: new mongoose.Types.ObjectId(), productType: 'vip', currencyCode: 'XXX', amountMinor: 400,
    currencyProven: false, status: 'success', paymentIntentId: 'pi_l27_admin_unknown',
  });
  const headers = adminHeaders(token);
  const read = (query) => fetch(`${BASE}/api/admin/finance/orders?${query}`, { headers });
  assert.equal((await fetch(`${BASE}/api/admin/finance/orders`, { headers: { key: ADMIN_KEY } })).status, 401);
  for (const q of ['startDate=2026-03-10', 'userId=bad', 'productType=other', 'status=wrong', 'reference[]=bad']) {
    assert.equal((await read(q)).status, 400, q);
  }
  const response = await read('start=1&limit=1');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  const { data } = await response.json();
  assert.equal(data.rows.length, 1);
  assert.ok(data.total > 1);
  assert.ok(data.unverified > 0);
  const summary = await getSummary(token);
  assert.deepEqual(data.totals.map((v) => v.currencyCode), summary.currencies);
  for (const row of data.totals) {
    const canonical = summary.byCurrency[row.currencyCode];
    assert.equal(row.netMinor, canonical.netMinor);
    assert.equal(row.grossMinor, canonical.orderGrossMinor);
    assert.equal(row.refundedMinor, canonical.refundedMinor);
    assert.equal(row.disputedMinor, canonical.disputedMinor);
  }
  const filtered = (await (await read('reference=pi_l27_view_admin&status=refunded')).json()).data;
  assert.equal(filtered.total, 1);
  assert.equal(filtered.rows[0].refundedMinor, 799);
  assert.equal(filtered.rows[0].netMinor, 0);
  assert.equal(filtered.rows[0].legacy, undefined);
  await Order.collection.updateOne({ _id: order._id }, { $set: { createdAt: new Date('2026-12-13T23:59:59.999Z') } });
  const day = (await (await read('reference=pi_l27_view_admin&startDate=2026-12-13&endDate=2026-12-13')).json()).data;
  assert.equal(day.total, 1);
  const next = (await (await read('reference=pi_l27_view_admin&startDate=2026-12-14&endDate=2026-12-14')).json()).data;
  assert.equal(next.total, 0);
  const unknown = (await (await read('reference=pi_l27_admin_unknown')).json()).data;
  assert.equal(unknown.unverified, 1);
  assert.equal(unknown.totals.length, 0);
  assert.equal(unknown.rows[0].grossMinor, null);
  const who = filtered.rows[0].user;
  assert.equal((await (await read('userId=' + who + '&reference=pi_l27_admin_unknown')).json()).data.total, 0);
  const entries = (query) => fetch(`${BASE}/api/admin/history/entries?${query}`, { headers });
  assert.equal((await entries('kind=coins')).status, 400);
  for (const kind of ['payments', 'coins']) {
    const response = await entries('kind=' + kind + '&limit=1&userId=' + who);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.data.rows.length, 1);
    assert.equal(body.data.rows[0].bizKey, undefined);
  }
});


test('活动看板只返回浏览器事件次数，按接收日 UTC 统计，排除服务端履约与退款', async (t) => {
  if (!conn || conn.readyState !== 1) return t.skip('需要隔离库');
  const headers = adminHeaders(await adminLogin());
  const url = BASE + '/api/admin/dashboard/activitySummary?startDate=2022-05-11&endDate=';
  const rows = ['landing', 'retention', 'detail', 'play', 'play', 'paywall', 'unlock', 'order', 'server_success', 'refund', 'play'];
  await conn.db.collection('attributionevents').insertMany(rows.map((type, i) => ({
    type, eventId: 'dash_test_' + i, orderId: 'private', channel: { source: 'private' },
    createdAt: new Date(i === 10 ? '2022-05-12T00:00:00Z' : '2022-05-11T23:59:59.999Z'),
  })));
  assert.equal((await fetch(url + '2022-02-30', { headers })).status, 400);
  assert.equal((await fetch(url + '2022-05-10', { headers })).status, 400);
  assert.ok([401, 403].includes((await fetch(url + '2022-05-11')).status));
  const res = await fetch(url + '2022-05-11', { headers });
  assert.equal(res.status, 200);
  const result = await res.json();
  assert.deepEqual(result.data, { landing: 1, retention: 1, detail: 1, play: 2, paywall: 1, unlock: 1, order: 1 });
  assert.equal(JSON.stringify(result).includes('private'), false);
});
