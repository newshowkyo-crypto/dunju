'use strict';

/**
 * L46 广告归因转化与收入核对回归。
 *
 * 集成层（隔离库 lumedrama_test_l46_attribution、端口 18146）：
 *   - 浏览器事件按 eventId 幂等：重复投递只记录一次；
 *   - 服务端成功/退款转化按订单去重（同一订单同类型只记一条）；
 *   - 归因渠道继承该用户最近一次落地/下单事件的渠道字段；
 *   - 后台汇总把归因流水与 Order 实收逐单核对，金额不一致进 mismatches；
 *   - 客户端不得伪造 server_success/refund 类型，未知字段一律拒绝。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const mongoose = require('mongoose');

const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');

const API_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.L46_API_PORT || 18146);
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l46_attribution');
const CLIENT_KEY = 'l46-client-key-0123456789';
const ADMIN_KEY = 'l46-admin-key-0123456789';
const JWT_SECRET = 'l46-integration-secret-0123456789';
const PASSWORD = 'Attribut1on!46';

let child = null;

function clientFetch(route, { method = 'GET', token = '', body, query } = {}) {
  const url = new URL(`${BASE}/api/client${route}`);
  if (query) for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  return fetch(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      key: CLIENT_KEY,
      ...(token ? { Authorization: token } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then(async (res) => ({ status: res.status, body: await res.json().catch(() => ({})) }));
}

function adminFetch(route, { method = 'GET', token = '', body, query } = {}) {
  const url = new URL(`${BASE}/api/admin${route}`);
  if (query) for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  return fetch(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      key: ADMIN_KEY,
      ...(token ? { Authorization: token } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then(async (res) => ({ status: res.status, body: await res.json().catch(() => ({})) }));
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
      CLIENT_KEY,
      ADMIN_KEY,
      JWT_SECRET,
      MEDIA_CREDENTIAL_SECRET: 'l46-media-secret-0123456789',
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

async function register(email) {
  const res = await clientFetch('/user/loginOrSignUp', {
    method: 'POST',
    body: { name: 'Attr User', email, password: PASSWORD },
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.data;
}

async function makeOrder(user, { amountMinor = 49900, currencyCode = 'usd' } = {}) {
  const Order = require(path.join(API_DIR, 'models', 'Order'));
  return Order.create({
    user: user._id,
    productType: 'coin',
    amountMinor,
    currencyCode,
    paymentIntentId: `pi_l46_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    status: 'success',
  });
}

async function adminToken() {
  const Admin = require(path.join(API_DIR, 'models', 'Admin'));
  const email = `admin_l46_${Date.now()}@example.test`;
  await Admin.create({ name: 'Attr Admin', email, password: PASSWORD });
  const login = await adminFetch('/admin/login', { method: 'POST', body: { email, password: PASSWORD } });
  assert.equal(login.body.status, true, JSON.stringify(login.body));
  return login.body.token;
}

test('L46 浏览器事件按 eventId 幂等且拒绝非法字段与服务端类型', async () => {
  const AttributionEvent = require(path.join(API_DIR, 'models', 'AttributionEvent'));
  const eventId = `evt_${Date.now()}_a`;
  const payload = {
    eventId,
    type: 'landing',
    channel: { source: 'newsletter', medium: 'email', campaign: 'launch' },
  };
  const first = await clientFetch('/attribution/event', { method: 'POST', body: payload });
  assert.equal(first.body.status, true, JSON.stringify(first.body));
  assert.equal(first.body.data.stored, true);
  assert.equal(first.body.data.duplicate, false);

  const second = await clientFetch('/attribution/event', { method: 'POST', body: payload });
  assert.equal(second.body.status, true);
  assert.equal(second.body.data.duplicate, true, '同 eventId 重复投递必须去重');
  assert.equal(await AttributionEvent.countDocuments({ eventId }), 1);

  const illegal = await clientFetch('/attribution/event', {
    method: 'POST',
    body: { eventId: `evt_${Date.now()}_b`, type: 'play', evil: 'x' },
  });
  assert.equal(illegal.status, 400);

  const forbidden = await clientFetch('/attribution/event', {
    method: 'POST',
    body: { eventId: `evt_${Date.now()}_c`, type: 'server_success', orderId: 'x' },
  });
  assert.equal(forbidden.status, 400, '客户端不得上报服务端转化');
});

test('L46 服务端成功转化按订单去重并继承渠道', async () => {
  const email = `attr_${Date.now()}@example.test`;
  const data = await register(email);
  await clientFetch('/attribution/event', {
    method: 'POST',
    token: data.token,
    body: {
      eventId: `evt_${Date.now()}_land`,
      type: 'landing',
      channel: { source: 'tg', medium: 'social', campaign: 'winter' },
    },
  });

  const order = await makeOrder(data.user);
  const attribution = require(path.join(API_DIR, 'services', 'attribution'));
  const first = await attribution.attributeOrderSuccess(order);
  assert.equal(first.duplicate, false);
  const retry = await attribution.attributeOrderSuccess(order);
  assert.equal(retry.duplicate, true, '同订单成功转化重试只能记一条');

  const AttributionEvent = require(path.join(API_DIR, 'models', 'AttributionEvent'));
  const rows = await AttributionEvent.find({ type: 'server_success', orderId: String(order._id) }).lean();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].channel.source, 'tg');
  assert.equal(rows[0].amountMinor, order.amountMinor);
});

test('L46 退款归因扣减净额且与订单实收可回查', async () => {
  const email = `refund_${Date.now()}@example.test`;
  const data = await register(email);
  await clientFetch('/attribution/event', {
    method: 'POST',
    token: data.token,
    body: {
      eventId: `evt_${Date.now()}_land`,
      type: 'landing',
      channel: { source: 'google', medium: 'cpc', campaign: 'brand' },
    },
  });

  const order = await makeOrder(data.user, { amountMinor: 99900, currencyCode: 'usd' });
  const attribution = require(path.join(API_DIR, 'services', 'attribution'));
  await attribution.attributeOrderSuccess(order);

  const RefundRecord = require(path.join(API_DIR, 'models', 'RefundRecord'));
  const refund = await RefundRecord.create({
    provider: 'stripe',
    orderId: String(order._id),
    userId: data.user._id,
    paymentIntentId: order.paymentIntentId,
    amountMinor: 99900,
    currencyCode: 'usd',
    status: 'succeeded',
    idempotencyKey: `k_${Date.now()}`,
  });
  const refundEvent = await attribution.attributeRefund(refund, { order });
  assert.equal(refundEvent.duplicate, false);
  const refundRetry = await attribution.attributeRefund(refund, { order });
  assert.equal(refundRetry.duplicate, true, '同退款记录重复归因只能记一条');

  const token = await adminToken();
  const summary = await adminFetch('/dashboard/attributionSummary?startDate=All&endDate=All', { token });
  assert.equal(summary.body.status, true, JSON.stringify(summary.body));
  const row = summary.body.data.byChannel.find((r) => r.source === 'google');
  assert.ok(row, '应存在 google 渠道行');
  assert.equal(row.successCount, 1);
  assert.equal(row.refundCount, 1);
  assert.equal(row.grossMinor, 99900);
  assert.equal(row.refundedMinor, 99900);
  assert.equal(row.netMinor, 0);
  // 与库内全部已归因订单的实收逐单核对（本文件其他用例也会产生归因订单）
  const AttributionEvent = require(path.join(API_DIR, 'models', 'AttributionEvent'));
  const Order = require(path.join(API_DIR, 'models', 'Order'));
  const successRows = await AttributionEvent.find({ type: 'server_success' }).lean();
  const attributedOrders = await Order.find({
    _id: { $in: [...new Set(successRows.map((r) => r.orderId).filter(Boolean))] },
  }).lean();
  const expectedUsd = attributedOrders
    .filter((o) => String(o.currencyCode).toLowerCase() === 'usd')
    .reduce((sum, o) => sum + Number(o.amountMinor), 0);
  assert.equal(
    summary.body.data.orders.grossMinorByCurrency.usd,
    expectedUsd,
    '汇总毛收必须等于已归因订单实收合计'
  );
  assert.deepEqual(summary.body.data.mismatches, []);
});

test('L46 归因金额与订单实收不一致进入 mismatches', async () => {
  const email = `mismatch_${Date.now()}@example.test`;
  const data = await register(email);
  const order = await makeOrder(data.user, { amountMinor: 2500, currencyCode: 'jpy' });
  const attribution = require(path.join(API_DIR, 'services', 'attribution'));
  await attribution.recordEvent({
    eventId: `srv_bad_${Date.now()}`,
    type: 'server_success',
    userId: data.user._id,
    orderId: String(order._id),
    amountMinor: 9999,
    currencyCode: 'jpy',
    channel: { source: 'tm', medium: 'display' },
  });

  const token = await adminToken();
  const summary = await adminFetch('/dashboard/attributionSummary?startDate=All&endDate=All', { token });
  const ids = summary.body.data.mismatches.map((m) => m.orderId);
  assert.ok(ids.includes(String(order._id)), '金额不一致必须被列出');
});
