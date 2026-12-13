'use strict';

/**
 * L25 写入订单再接测试支付网关（回归）。
 *
 * 验收：服务端先创建待支付订单，再按订单报价创建支付意图；意图与订单关联并可被
 * 客户端独立查询；失败、取消、3DS 与处理中状态不触发履约。
 *
 * 单元部分：意图状态映射与 Stripe 瞬时错误重试策略。
 * 隔离集成部分：库 lumedrama_l25_payment / lumedrama_l25_stub_*，端口 18125–18126。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const mongoose = require('mongoose');
const { resolveTestMongoUri, createTestConnection, dropGuarded } = require('./helpers/test-db');

const {
  describePaymentIntent,
  decideFulfillment,
  requestWithRetry,
  isRetryableStripeError,
} = require('../services/payments/stripe');
const { describeOrderPayment } = require('../services/order-service');

const API_DIR = path.resolve(__dirname, '..');
const CLIENT_KEY = 'l25-client-key';

// ---------- 单元：意图状态 ----------

test('支付意图状态映射覆盖成功/处理中/3DS/失败/取消', () => {
  const succeeded = describePaymentIntent({ id: 'pi_1', status: 'succeeded' });
  assert.equal(succeeded.state, 'succeeded');
  assert.equal(succeeded.fulfilled, true);
  assert.equal(decideFulfillment(succeeded), 'fulfill');

  const processing = describePaymentIntent({ id: 'pi_2', status: 'processing' });
  assert.equal(processing.state, 'processing');
  assert.equal(processing.fulfilled, false);
  assert.equal(decideFulfillment(processing), 'hold');

  const action = describePaymentIntent({ id: 'pi_3', status: 'requires_action', client_secret: 'sec_3' });
  assert.equal(action.state, 'requires_action');
  assert.equal(action.requiresAction, true);
  assert.equal(action.clientSecret, 'sec_3');
  assert.equal(decideFulfillment(action), 'hold');

  const failed = describePaymentIntent({
    id: 'pi_4',
    status: 'requires_payment_method',
    last_payment_error: { message: 'Your card was declined.' },
  });
  assert.equal(failed.state, 'failed');
  assert.equal(failed.message, 'Your card was declined.');
  assert.equal(decideFulfillment(failed), 'mark-failed');

  const canceled = describePaymentIntent({ id: 'pi_5', status: 'canceled' });
  assert.equal(canceled.state, 'canceled');
  assert.equal(decideFulfillment(canceled), 'mark-canceled');

  const pending = describePaymentIntent({ id: 'pi_6', status: 'requires_confirmation' });
  assert.equal(pending.state, 'pending');
  assert.equal(decideFulfillment(pending), 'hold');
});

// ---------- 单元：Stripe 重试策略 ----------

test('仅对连接错误与 5xx/429 类瞬时错误重试，其余立即抛出', async () => {
  assert.equal(isRetryableStripeError({ type: 'StripeConnectionError' }), true);
  assert.equal(isRetryableStripeError({ statusCode: 503 }), true);
  assert.equal(isRetryableStripeError({ statusCode: 429 }), true);
  assert.equal(isRetryableStripeError({ statusCode: 400 }), false);
  assert.equal(isRetryableStripeError({ type: 'StripeInvalidRequestError' }), false);
  assert.equal(isRetryableStripeError(null), false);

  let calls = 0;
  const retried = await requestWithRetry(
    async () => {
      calls += 1;
      if (calls < 3) throw { statusCode: 503, message: 'temporary' };
      return { id: 'ok' };
    },
    { retries: 2, baseDelayMs: 1 }
  );
  assert.deepEqual(retried, { id: 'ok' });
  assert.equal(calls, 3);

  let badCalls = 0;
  await assert.rejects(
    requestWithRetry(
      async () => {
        badCalls += 1;
        throw { statusCode: 400, message: 'bad request' };
      },
      { retries: 3, baseDelayMs: 1 }
    )
  );
  assert.equal(badCalls, 1, '非瞬时错误不得重试');

  let exhausted = 0;
  await assert.rejects(
    requestWithRetry(
      async () => {
        exhausted += 1;
        throw { statusCode: 500, message: 'down' };
      },
      { retries: 2, baseDelayMs: 1 }
    )
  );
  assert.equal(exhausted, 3, '重试次数耗尽后抛出');
});

// ---------- 单元：订单支付快照描述 ----------

test('订单快照描述暴露状态/币种/最小单位金额', () => {
  const row = {
    _id: 'order-1',
    status: 'success',
    paymentIntentId: 'pi_1',
    productType: 'coin',
    currencyCode: 'USD',
    amountMinor: 799,
  };
  const desc = describeOrderPayment(row);
  assert.equal(desc.state, 'succeeded');
  assert.equal(desc.status, 'success');
  assert.equal(desc.orderId, 'order-1');
  assert.equal(desc.paymentIntentId, 'pi_1');
  assert.equal(desc.currencyCode, 'USD');
  assert.equal(desc.amountMinor, 799);
});

// ---------- 隔离集成（self-boot） ----------

const SANDBOX_PORT = 18125;
const SANDBOX_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l25_payment');
const STUB_ACTION_PORT = 18126;
const STUB_ACTION_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l25_stub_action');
const STUB_FAILED_PORT = 18127;
const STUB_FAILED_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l25_stub_failed');

let sandboxChild = null;
let stubActionChild = null;
let stubFailedChild = null;
let sandboxConn = null;
let stubActionConn = null;
let stubFailedConn = null;

async function dropDb(uri) {
  const conn = await createTestConnection(uri);
  try {
    await dropGuarded(conn);
  } finally {
    await conn.close();
  }
}

function spawnServer(port, uri, extraEnv = {}) {
  return spawn(process.execPath, ['server.js'], {
    cwd: API_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      MONGO_URI: uri,
      CLIENT_KEY,
      ADMIN_KEY: 'l25-admin-key',
      JWT_SECRET: 'l25-jwt-secret',
      NODE_ENV: 'test',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function waitReady(port, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let last = 'no attempt';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return;
      last = `HTTP ${res.status}`;
    } catch (err) {
      last = err.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`API ${port} 未就绪：${last}`);
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  child.kill('SIGTERM');
  await Promise.race([
    new Promise((resolve) => child.once('exit', resolve)),
    new Promise((resolve) => setTimeout(resolve, 5000)),
  ]);
  if (child.exitCode === null) child.kill('SIGKILL');
}

before(async () => {
  if (process.env.MARKET_PAYMENT_SELF_BOOT !== '1') return;

  await Promise.all([dropDb(SANDBOX_URI), dropDb(STUB_ACTION_URI), dropDb(STUB_FAILED_URI)]);

  sandboxChild = spawnServer(SANDBOX_PORT, SANDBOX_URI, { PAYMENT_ADAPTER: 'sandbox' });
  stubActionChild = spawnServer(STUB_ACTION_PORT, STUB_ACTION_URI, {
    PAYMENT_ADAPTER: 'stub',
    PAYMENT_STUB_SCENARIO: 'requires_action',
  });
  stubFailedChild = spawnServer(STUB_FAILED_PORT, STUB_FAILED_URI, {
    PAYMENT_ADAPTER: 'stub',
    PAYMENT_STUB_SCENARIO: 'failed',
  });
  for (const child of [sandboxChild, stubActionChild, stubFailedChild]) {
    child.stdout.on('data', (chunk) => process.stdout.write(`[api] ${chunk}`));
    child.stderr.on('data', (chunk) => process.stderr.write(`[api:err] ${chunk}`));
  }
  await Promise.all([
    waitReady(SANDBOX_PORT),
    waitReady(STUB_ACTION_PORT),
    waitReady(STUB_FAILED_PORT),
  ]);

  sandboxConn = await createTestConnection(SANDBOX_URI);
  stubActionConn = await createTestConnection(STUB_ACTION_URI);
  stubFailedConn = await createTestConnection(STUB_FAILED_URI);

  const Setting = require(path.join(API_DIR, 'models', 'Setting'));
  const CoinPlan = require(path.join(API_DIR, 'models', 'CoinPlan'));
  const VipPlan = require(path.join(API_DIR, 'models', 'VipPlan'));
  const base = {
    siteName: 'Lume Drama',
    stripeSwitch: true,
    currency: { name: 'US Dollar', symbol: '$', countryCode: 'USA', currencyCode: 'USD', isDefault: true },
  };
  for (const conn of [sandboxConn, stubActionConn, stubFailedConn]) {
    await conn.db.collection('settings').insertOne(base);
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
  }
});

after(async () => {
  await stopChild(sandboxChild);
  await stopChild(stubActionChild);
  await stopChild(stubFailedChild);
  for (const conn of [sandboxConn, stubActionConn, stubFailedConn]) {
    if (conn) {
      await dropGuarded(conn);
      await conn.close();
    }
  }
});

function guard(t) {
  if (!sandboxConn || sandboxConn.readyState !== 1) return t.skip('需要隔离库');
}

async function register(conn, port, email) {
  const res = await fetch(`http://127.0.0.1:${port}/api/client/user/loginOrSignUp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: CLIENT_KEY },
    body: JSON.stringify({ name: 'L25 User', email, password: 'L25-Passw0rd!' }),
  });
  const json = await res.json();
  assert.equal(res.status, 200, `登录失败：${JSON.stringify(json)}`);
  return json.data;
}

function headers(token) {
  const h = { key: CLIENT_KEY, 'Content-Type': 'application/json' };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

const oid = (v) => new mongoose.Types.ObjectId(String(v));

async function userCoins(conn, userId) {
  const row = await conn.db.collection('users').findOne({ _id: oid(userId) });
  return row ? row.coins : null;
}

async function postPayment(port, token, payload) {
  return fetch(`http://127.0.0.1:${port}/api/client/coinplan/processStripePayment`, {
    method: 'POST',
    headers: headers(token),
    body: JSON.stringify(payload),
  });
}

test('沙箱：先建订单再建意图，意图与订单关联且状态可查', async (t) => {
  guard(t);
  const { token, user } = await register(
    sandboxConn,
    SANDBOX_PORT,
    `l25-sandbox-${Date.now()}@example.test`
  );

  const coinsBefore = await userCoins(sandboxConn, user._id);
  const res = await postPayment(SANDBOX_PORT, token, {
    coinPlanId: (await sandboxConn.db.collection('coinplans').findOne())._id.toString(),
    token: 'pm_test',
    currency: 'usd',
  });
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.status, true);
  assert.match(json.message, /sandbox/);
  assert.ok(json.data?.orderId, '应返回订单号');
  assert.match(json.data?.paymentIntent?.id || '', /^pi_sandbox_/);

  const orderId = oid(json.data.orderId);
  const order = await sandboxConn.db.collection('orders').findOne({ _id: orderId });
  assert.ok(order, '订单应落库');
  assert.equal(order.status, 'success');
  assert.equal(order.productType, 'coin');
  assert.equal(order.currencyCode, 'USD');
  assert.equal(order.currencyProven, true);
  assert.equal(order.amountMinor, 799, '按有效报价 7.99 的最小单位记录');
  assert.equal(order.offerAmountMinor, 799);
  assert.equal(order.paymentIntentId, json.data.paymentIntent.id, '订单关联支付意图');
  assert.equal(order.user.toString(), user._id.toString());

  const after = await sandboxConn.db.collection('users').findOne({ _id: oid(user._id) });
  assert.equal(after.coins - coinsBefore, 110, '沙箱成功应净增 110 金币');
  const payments = await sandboxConn.db
    .collection('paymenthistories')
    .find({ user: oid(user._id), planType: 'coin' })
    .toArray();
  assert.equal(payments.length, 1);
  assert.equal(payments[0].uniqueId, order.paymentIntentId);

  const statusRes = await fetch(
    `http://127.0.0.1:${SANDBOX_PORT}/api/client/coinplan/fetchPaymentStatus?orderId=${orderId}`,
    { headers: headers(token) }
  );
  assert.equal(statusRes.status, 200);
  const statusJson = await statusRes.json();
  assert.equal(statusJson.status, true);
  assert.equal(statusJson.data.state, 'succeeded');
  assert.equal(statusJson.data.paymentIntentId, order.paymentIntentId);
  assert.equal(statusJson.data.amountMinor, 799);

  const anonRes = await fetch(
    `http://127.0.0.1:${SANDBOX_PORT}/api/client/coinplan/fetchPaymentStatus?orderId=${orderId}`,
    { headers: headers() }
  );
  assert.equal(anonRes.status, 401);
});

test('沙箱：同一购买请求并发只生成一笔订单，丢失响应可按请求号查单', async (t) => {
  guard(t);
  const { token, user } = await register(sandboxConn, SANDBOX_PORT, `checkout-${Date.now()}@example.test`);
  const checkoutAttempt = require('node:crypto').randomBytes(16).toString('hex');
  const body = {
    coinPlanId: String((await sandboxConn.db.collection('coinplans').findOne())._id),
    token: 'pm_test', currency: 'usd', checkoutAttempt,
  };
  const before = await userCoins(sandboxConn, user._id);
  const results = await Promise.all([1, 2].map(async () => {
    const res = await postPayment(SANDBOX_PORT, token, body);
    assert.equal(res.status, 200);
    return res.json();
  }));
  assert.ok(results[0].data.orderId);
  assert.equal(results[0].data.orderId, results[1].data.orderId);
  assert.equal((await userCoins(sandboxConn, user._id)) - before, 110);
  assert.equal(await sandboxConn.db.collection('orders').countDocuments({ user: oid(user._id) }), 1);
  const path = `http://127.0.0.1:${SANDBOX_PORT}/api/client/coinplan/fetchPaymentStatus?checkoutAttempt=${checkoutAttempt}`;
  const state = await fetch(path, { headers: headers(token) });
  assert.equal((await state.json()).data.state, 'succeeded');
  const other = await register(sandboxConn, SANDBOX_PORT, `other-${Date.now()}@example.test`);
  assert.equal((await fetch(path, { headers: headers(other.token) })).status, 404);
  assert.equal((await postPayment(SANDBOX_PORT, token, { ...body, checkoutAttempt: 'invalid' })).status, 400);
});

test('沙箱：VIP 支付同样先建订单并完成激活', async (t) => {
  guard(t);
  const { token, user } = await register(
    sandboxConn,
    SANDBOX_PORT,
    `l25-vip-${Date.now()}@example.test`
  );
  const res = await fetch(
    `http://127.0.0.1:${SANDBOX_PORT}/api/client/vipPlan/processStripeVipPayment`,
    {
      method: 'POST',
      headers: headers(token),
      body: JSON.stringify({
        vipPlanId: (await sandboxConn.db.collection('vipplans').findOne())._id.toString(),
        token: 'pm_test',
        currency: 'usd',
      }),
    }
  );
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.status, true);
  const vipOrderId = oid(json.data.orderId);
  const order = await sandboxConn.db.collection('orders').findOne({ _id: vipOrderId });
  assert.equal(order.productType, 'vip');
  assert.equal(order.status, 'success');
  assert.equal(order.amountMinor, 1999);
  const after = await sandboxConn.db.collection('users').findOne({ _id: oid(user._id) });
  assert.equal(after.isVip, true);
  assert.ok(after.planExpiry);
});

test('沙箱：跨区币种被拒且不产生订单', async (t) => {
  guard(t);
  const { token } = await register(
    sandboxConn,
    SANDBOX_PORT,
    `l25-region-${Date.now()}@example.test`
  );
  const before = await sandboxConn.db.collection('orders').countDocuments({});
  const res = await postPayment(SANDBOX_PORT, token, {
    coinPlanId: (await sandboxConn.db.collection('coinplans').findOne())._id.toString(),
    currency: 'jpy',
  });
  assert.equal(res.status, 400);
  const json = await res.json();
  assert.equal(json.status, false);
  assert.match(json.message, /region/i);
  const after = await sandboxConn.db.collection('orders').countDocuments({});
  assert.equal(after, before, '被拒请求不得创建订单');
});

test('stub 3DS：返回 client_secret 且订单保持待支付、不发货', async (t) => {
  guard(t);
  const { token, user } = await register(
    stubActionConn,
    STUB_ACTION_PORT,
    `l25-3ds-${Date.now()}@example.test`
  );
  const coinsBefore = await userCoins(stubActionConn, user._id);
  const res = await postPayment(STUB_ACTION_PORT, token, {
    coinPlanId: (await stubActionConn.db.collection('coinplans').findOne())._id.toString(),
    currency: 'usd',
  });
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.status, true);
  assert.equal(json.requires_action, true);
  assert.ok(json.payment_intent_client_secret, '应下发客户端密钥');
  assert.equal(json.data.orderId && String(json.data.orderId).length > 0, true);

  const actionOrderId = oid(json.data.orderId);
  const order = await stubActionConn.db.collection('orders').findOne({ _id: actionOrderId });
  assert.equal(order.status, 'pending', '3DS 未完成不得履约');
  assert.ok(order.paymentIntentId.startsWith('pi_stub_'));
  const coinsAfter = await userCoins(stubActionConn, user._id);
  assert.equal(coinsAfter, coinsBefore, '处理中不得发放金币');
});

test('stub 失败：订单标记失败且不发货', async (t) => {
  guard(t);
  const { token, user } = await register(
    stubFailedConn,
    STUB_FAILED_PORT,
    `l25-failed-${Date.now()}@example.test`
  );
  const coinsBefore = await userCoins(stubFailedConn, user._id);
  const res = await postPayment(STUB_FAILED_PORT, token, {
    coinPlanId: (await stubFailedConn.db.collection('coinplans').findOne())._id.toString(),
    currency: 'usd',
  });
  const json = await res.json();
  assert.equal(json.status, false);
  assert.match(json.message, /declined/i);
  const failedOrderId = oid(json.data.orderId);
  const order = await stubFailedConn.db.collection('orders').findOne({ _id: failedOrderId });
  assert.equal(order.status, 'failed');
  const coinsAfter = await userCoins(stubFailedConn, user._id);
  assert.equal(coinsAfter, coinsBefore, '失败不得发放金币');
});
