'use strict';

/**
 * L84 归因收入缺失检查与补偿（服务层集成回归）。
 *
 * 隔离环境：库 lumedrama_test_l84_attribution_financial（守卫仅回环 + lumedrama*），
 * 仅 127.0.0.1，不触达真实网关或生产数据。
 *
 * 覆盖：
 * - 归因服务暂不可用时交易仍完成，缺失转化经补偿只记一次；
 * - 核对报告区分缺失、金额/币种不一致与未知历史记录；
 * - 退款方向同样可核对、补偿且去重；
 * - conversionKey 并发唯一约束（同单/同键只留一条）；
 * - 存量重复 conversionKey 迁移幂等收敛；
 * - 订单渠道归属限定有效时间窗，窗外归因为 direct。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');

const attribution = require('../services/attribution');
const AttributionEvent = require('../models/AttributionEvent');
const Order = require('../models/Order');
const User = require('../models/User');
const CoinPlan = require('../models/CoinPlan');
const RefundRecord = require('../models/RefundRecord');
const { fulfillOrder } = require('../services/payments/fulfill');

const API_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.L84_API_PORT || 18204);
const BASE = `http://127.0.0.1:${PORT}`;
const CLIENT_KEY = 'l84-client-key-0123456789';
const ADMIN_KEY = 'l84-admin-key-0123456789';
const JWT_SECRET = 'l84-integration-secret-0123456789';
const PASSWORD = 'Attribut1on!84';
let child = null;

const MONGO_URI = resolveTestMongoUri(
  'mongodb://127.0.0.1:27017/lumedrama_test_l84_attribution_financial'
);

before(async () => {
  await connectTestMongoose(MONGO_URI);
  await dropGuarded(mongoose.connection);
  await AttributionEvent.syncIndexes();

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
      MEDIA_CREDENTIAL_SECRET: 'l84-media-secret-0123456789',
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
    if (Date.now() > deadline) throw new Error('L84 API 未在 30s 内就绪');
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
  await mongoose.disconnect();
});

let seq = 0;
function uniqueTag(prefix) {
  seq += 1;
  return `${prefix}_${Date.now()}_${seq}`;
}

async function makeUser(tag) {
  return User.create({
    name: `L84 ${tag}`,
    email: `${uniqueTag(tag).toLowerCase()}@example.test`,
    password: 'Passw0rd!84',
  });
}

async function makeCoinOrder(user, { amountMinor = 49900, currency = 'usd', status = 'pending' } = {}) {
  const plan = await CoinPlan.create({
    coin: 1000,
    price: Number(amountMinor) / 100,
    productKey: uniqueTag('coin'),
  });
  return Order.create({
    user: user._id,
    productType: 'coin',
    productId: String(plan._id),
    currencyCode: currency,
    amountMinor,
    chargedAmountMinor: amountMinor,
    chargedCurrencyCode: currency,
    paymentIntentId: uniqueTag('pi'),
    status,
    currencyProven: true,
  });
}

test('归因暂不可用时交易仍完成，缺失转化经补偿只记一次', async () => {
  const user = await makeUser('compensate');
  const order = await makeCoinOrder(user);
  const intent = {
    id: order.paymentIntentId,
    amount: order.amountMinor,
    currency: order.currencyCode,
  };

  // 模拟归因服务不可用：fulfill 内 noteOrderAttribution 捕获异常，不得阻断履约
  const original = attribution.attributeOrderSuccess;
  attribution.attributeOrderSuccess = async () => {
    throw new Error('attribution unavailable');
  };
  let credited;
  try {
    credited = await fulfillOrder(order, intent);
  } finally {
    attribution.attributeOrderSuccess = original;
  }

  assert.equal(credited.ok, true, JSON.stringify(credited));
  const fresh = await Order.findById(order._id).lean();
  assert.equal(fresh.status, 'success', '归因故障不得阻断交易完成');
  assert.equal(
    await AttributionEvent.countDocuments({ type: 'server_success', orderId: String(order._id) }),
    0,
    '故障期间不得有转化入库'
  );

  const first = await attribution.compensateMissingAttribution();
  assert.equal(first.missingOrders, 1, JSON.stringify(first));
  assert.equal(first.compensatedOrders, 1, JSON.stringify(first));
  const rows = await AttributionEvent.find({
    type: 'server_success',
    orderId: String(order._id),
  }).lean();
  assert.equal(rows.length, 1, '补偿必须补出且只补出一条');
  assert.equal(rows[0].amountMinor, order.amountMinor);

  const second = await attribution.compensateMissingAttribution();
  assert.equal(second.missingOrders, 0, '重复补偿必须识别为已补齐');
  assert.equal(
    await AttributionEvent.countDocuments({ type: 'server_success' }),
    1,
    '重复补偿不得产生第二条'
  );
});

test('核对报告区分缺失、金额/币种不一致与未知历史记录', async () => {
  const user = await makeUser('report');
  const order = await makeCoinOrder(user, { amountMinor: 79900, status: 'success' });
  await attribution.attributeOrderSuccess(order);
  await AttributionEvent.updateOne(
    { type: 'server_success', orderId: String(order._id) },
    { $set: { amountMinor: 1 } }
  );
  await AttributionEvent.create({
    eventId: uniqueTag('srv_unknown'),
    type: 'server_success',
    orderId: 'ord_missing_history',
    amountMinor: 100,
    currencyCode: 'usd',
    channel: {},
  });

  const report = await attribution.attributionLedgerReport();
  assert.ok(
    report.orders.mismatches.some(
      (m) => m.orderId === String(order._id) && m.reason === 'amount-mismatch'
    ),
    JSON.stringify(report.orders)
  );
  assert.ok(
    report.unknownEvents.some((e) => e.orderId === 'ord_missing_history'),
    '指向不存在订单的未知历史记录必须可见'
  );
  assert.equal(
    report.orders.missing.filter((x) => x.orderId === String(order._id)).length,
    0,
    '已有归因不得报缺失'
  );
  assert.equal(
    report.orders.attributed,
    report.orders.total - report.orders.missing.length,
    '报告计数必须自洽'
  );

  // 另一笔成功订单完全未归因时进入缺失列表
  const other = await makeCoinOrder(user, { amountMinor: 19900, status: 'success' });
  const again = await attribution.attributionLedgerReport();
  const missingIds = again.orders.missing.map((x) => x.orderId);
  assert.ok(missingIds.includes(String(other._id)), JSON.stringify(again.orders.missing));
});

test('退款缺失可核对并补偿一次，金额随原订单可回查', async () => {
  const user = await makeUser('refund');
  const order = await makeCoinOrder(user, { amountMinor: 99900, status: 'success' });
  await attribution.attributeOrderSuccess(order);
  const refund = await RefundRecord.create({
    provider: 'stripe',
    orderId: order._id,
    userId: user._id,
    paymentIntentId: order.paymentIntentId,
    amountMinor: 99900,
    currencyCode: 'usd',
    status: 'succeeded',
    idempotencyKey: uniqueTag('refund'),
    succeededAt: new Date(),
  });

  const first = await attribution.compensateMissingAttribution();
  assert.equal(first.missingRefunds, 1, JSON.stringify(first));
  assert.equal(first.compensatedRefunds, 1, JSON.stringify(first));
  const rows = await AttributionEvent.find({
    type: 'refund',
    orderId: String(order._id),
  }).lean();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].amountMinor, 99900);
  assert.equal(rows[0].conversionKey, String(refund._id), '退款去重键必须跟随退款记录');

  const second = await attribution.compensateMissingAttribution();
  assert.equal(second.missingRefunds, 0);
  assert.equal(await AttributionEvent.countDocuments({ type: 'refund' }), 1);
});

test('并发补发与重复投递只产生一条服务端转化', async () => {
  const user = await makeUser('concurrent');
  const order = await makeCoinOrder(user, { amountMinor: 500 });

  await Promise.all(Array.from({ length: 8 }, () => attribution.attributeOrderSuccess(order)));
  assert.equal(
    await AttributionEvent.countDocuments({ type: 'server_success', orderId: String(order._id) }),
    1,
    '并发补偿必须命中唯一约束只留一条'
  );

  const dup = await attribution.recordEvent({
    eventId: uniqueTag('srv_dup'),
    type: 'server_success',
    orderId: String(order._id),
    conversionKey: String(order._id),
    amountMinor: order.amountMinor,
    currencyCode: 'usd',
    channel: {},
  });
  assert.equal(dup.duplicate, true, '同 conversionKey 不同 eventId 必须按去重返回');
  assert.equal(
    await AttributionEvent.countDocuments({ type: 'server_success', orderId: String(order._id) }),
    1,
    '去重路径不得新增记录'
  );
});

test('存量重复 conversionKey 迁移收敛为一条且可重复执行', async () => {
  const indexes = await AttributionEvent.collection.indexes();
  const target = indexes.find((ix) => ix.unique && Array.isArray(ix.key?.conversionKey ? Object.keys(ix.key) : []));
  if (!target) {
    // 未建唯一索引时先建，再删除以构造存量冲突场景
    await AttributionEvent.syncIndexes();
  }
  const uniqueIndex = (await AttributionEvent.collection.indexes()).find(
    (ix) => ix.unique && ix.key && ix.key.conversionKey === 1 && ix.key.type === 1
  );
  assert.ok(uniqueIndex, '应存在 conversionKey+type 唯一约束');
  await AttributionEvent.collection.dropIndex(uniqueIndex.name);

  const user = await makeUser('migrate');
  const order = await makeCoinOrder(user, { amountMinor: 600, status: 'success' });
  await AttributionEvent.create({
    eventId: uniqueTag('dup_a'),
    type: 'server_success',
    orderId: String(order._id),
    conversionKey: String(order._id),
    amountMinor: 600,
    currencyCode: 'usd',
    channel: { source: 'keep-a' },
  });
  await AttributionEvent.create({
    eventId: uniqueTag('dup_b'),
    type: 'server_success',
    orderId: String(order._id),
    conversionKey: String(order._id),
    amountMinor: 600,
    currencyCode: 'usd',
    channel: { source: 'drop-b' },
  });

  const first = await attribution.migrateAttributionDedup();
  assert.equal(first.removed, 1, JSON.stringify(first));
  const kept = await AttributionEvent.find({
    conversionKey: String(order._id),
    type: 'server_success',
  }).lean();
  assert.equal(kept.length, 1, '存量冲突必须收敛为一条');
  assert.ok(['keep-a', 'drop-b'].includes(kept[0].channel.source));

  const second = await attribution.migrateAttributionDedup();
  assert.equal(second.removed, 0, '重复迁移必须幂等');
  assert.equal(
    await AttributionEvent.countDocuments({ conversionKey: String(order._id), type: 'server_success' }),
    1
  );
});

test('订单渠道归属限定有效时间窗，窗外归因为 direct', async () => {
  const user = await makeUser('window');
  const order = await makeCoinOrder(user, { amountMinor: 8800, status: 'success' });

  const daysAgo = (days) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  await AttributionEvent.create({
    eventId: uniqueTag('land_old'),
    type: 'landing',
    userId: user._id,
    channel: { source: 'old-channel' },
    ts: daysAgo(40),
  });

  const outside = await attribution.attributeOrderSuccess(order);
  assert.equal(outside.duplicate, false);
  const outsideRows = await AttributionEvent.find({
    type: 'server_success',
    orderId: String(order._id),
  }).lean();
  assert.equal(outsideRows[0].channel.source, '', '超出时间窗不得继承旧渠道');

  const recentUser = await makeUser('window-recent');
  const recentOrder = await makeCoinOrder(recentUser, { amountMinor: 8800, status: 'success' });
  await AttributionEvent.create({
    eventId: uniqueTag('land_recent'),
    type: 'landing',
    userId: recentUser._id,
    channel: { source: 'recent-channel' },
    ts: daysAgo(10),
  });
  await attribution.attributeOrderSuccess(recentOrder);
  const recentRows = await AttributionEvent.find({
    type: 'server_success',
    orderId: String(recentOrder._id),
  }).lean();
  assert.equal(recentRows[0].channel.source, 'recent-channel', '窗口内渠道必须继承');

  const window = attribution.ATTRIBUTION_WINDOW_DAYS;
  assert.equal(window, 30, '有效时间窗应为 30 天');
});

test('后台入口受保护且补偿/报告/迁移可用', async () => {
  const adminCol = mongoose.connection.db.collection('admins');
  await adminCol.deleteMany({ email: 'l84boss@example.test' });
  await adminCol.insertOne({
    name: 'L84 Boss',
    email: 'l84boss@example.test',
    password: bcrypt.hashSync(PASSWORD, 10),
    isActive: true,
    sessionVersion: 0,
  });

  const unauthorized = await fetch(`${BASE}/api/admin/finance/attribution/report`);
  assert.ok(
    [401, 403].includes(unauthorized.status),
    `未授权访问必须被拒，实际 ${unauthorized.status}`
  );

  const login = await fetch(`${BASE}/api/admin/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: ADMIN_KEY },
    body: JSON.stringify({ email: 'l84boss@example.test', password: PASSWORD }),
  });
  const loginJson = await login.json();
  assert.equal(login.status, 200, JSON.stringify(loginJson));
  assert.equal(loginJson.status, true, '管理员登录失败');
  const token = loginJson.token;
  const headers = { key: ADMIN_KEY, Authorization: token, 'Content-Type': 'application/json' };

  const reportRes = await fetch(
    `${BASE}/api/admin/finance/attribution/report?startDate=All&endDate=All`,
    { headers }
  );
  assert.equal(reportRes.status, 200);
  const reportJson = await reportRes.json();
  assert.equal(reportJson.status, true, JSON.stringify(reportJson));
  assert.ok(typeof reportJson.data.orders.total === 'number', '报告应含订单计数');

  const compRes = await fetch(`${BASE}/api/admin/finance/attribution/compensate`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ limit: 5 }),
  });
  assert.equal(compRes.status, 200);
  const compJson = await compRes.json();
  assert.equal(compJson.status, true, JSON.stringify(compJson));
  assert.equal(typeof compJson.data.missingOrders, 'number');

  const migRes = await fetch(`${BASE}/api/admin/finance/attribution/migrate-dedup`, {
    method: 'POST',
    headers,
    body: JSON.stringify({}),
  });
  assert.equal(migRes.status, 200);
  const migJson = await migRes.json();
  assert.equal(migJson.status, true, JSON.stringify(migJson));
  assert.equal(typeof migJson.data.removed, 'number');
});
