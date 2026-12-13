'use strict';

/**
 * L98 财务归因补偿批次与实收实退对账（服务层集成回归）。
 *
 * 隔离环境：库 lumedrama_test_l98_attribution_batches（守卫仅回环 + lumedrama*），
 * 仅 127.0.0.1，不触达真实网关或生产数据。
 *
 * 覆盖复查缺口：
 * - limit=1 且首批已被覆盖时，仍能扫描到后续真正缺失的订单/退款（连跑不漏）；
 * - 同一业务键并发补偿：数据库只新增一条，响应汇总只计一次新增；
 * - 报价与实扣币种金额不同（1000 USD / 900 CAD）时按已证实扣出具；
 * - 错币种退款在台账报告中可见；
 * - 跨日迟到补偿按业务时间落入原历史窗口；
 * - 两笔部分退款的实退合计与净额在数据库及 API 汇总一致。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const mongoose = require('mongoose');

const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');

const attribution = require('../services/attribution');
const AttributionEvent = require('../models/AttributionEvent');
const Order = require('../models/Order');
const User = require('../models/User');
const CoinPlan = require('../models/CoinPlan');
const RefundRecord = require('../models/RefundRecord');

const MONGO_URI = resolveTestMongoUri(
  'mongodb://127.0.0.1:27017/lumedrama_test_l98_attribution_batches'
);

before(async () => {
  await connectTestMongoose(MONGO_URI);
  await dropGuarded(mongoose.connection);
  await AttributionEvent.syncIndexes();
});

after(async () => {
  await mongoose.disconnect();
});

let seq = 0;
function uniqueTag(prefix) {
  seq += 1;
  return `${prefix}_${Date.now()}_${seq}`;
}

async function makeUser(tag) {
  return User.create({
    name: `L98 ${tag}`,
    email: `${uniqueTag(tag).toLowerCase()}@example.test`,
    password: 'Passw0rd!98',
  });
}

/**
 * 构造已收款订单。chargedAmountMinor/chargedCurrencyCode 缺省跟随报价口径。
 * backdate：直接写原生集合以固定业务时间（订单创建=成交日）。
 */
async function makeOrder(
  user,
  {
    amountMinor = 1000,
    currency = 'usd',
    charged = null,
    chargedCurrency = null,
    status = 'success',
    businessDate = null,
  } = {}
) {
  const plan = await CoinPlan.create({
    coin: 100,
    price: Number(amountMinor) / 100,
    productKey: uniqueTag('coin'),
  });
  const order = await Order.create({
    user: user._id,
    productType: 'coin',
    productId: String(plan._id),
    currencyCode: currency,
    amountMinor,
    chargedAmountMinor: charged == null ? amountMinor : charged,
    chargedCurrencyCode: chargedCurrency == null ? currency : chargedCurrency,
    paymentIntentId: uniqueTag('pi'),
    status,
    currencyProven: true,
  });
  if (businessDate) {
    const at = new Date(businessDate);
    await Order.collection.updateOne(
      { _id: order._id },
      { $set: { createdAt: at, updatedAt: at, succeededAt: at } }
    );
  }
  return Order.findById(order._id).lean();
}

async function seedSucceededRefund(order, { amountMinor, currency = 'usd', succeededAt = null }) {
  const record = await RefundRecord.create({
    provider: 'stripe',
    orderId: order._id,
    userId: order.user,
    paymentIntentId: order.paymentIntentId,
    amountMinor,
    currencyCode: currency,
    status: 'succeeded',
    idempotencyKey: uniqueTag('refund'),
    requestedAt: new Date(),
    acceptedAt: new Date(),
    succeededAt: succeededAt ? new Date(succeededAt) : new Date(),
  });
  return RefundRecord.findById(record._id).lean();
}

test('limit=1 且首批已覆盖时仍能扫到后续漏项，连跑收敛不漏', async () => {
  const user = await makeUser('scan');
  const first = await makeOrder(user, { amountMinor: 1111 });
  const second = await makeOrder(user, { amountMinor: 2222 });
  const third = await makeOrder(user, { amountMinor: 3333 });

  // 最早一笔已归因：旧实现 limit=1 会停在它上面，后续两笔永远漏记
  await attribution.attributeOrderSuccess(first);

  const run1 = await attribution.compensateMissingAttribution({ limit: 1 });
  assert.equal(run1.missingOrders, 1, JSON.stringify(run1));
  assert.equal(run1.compensatedOrders, 1, JSON.stringify(run1));
  assert.equal(
    await AttributionEvent.countDocuments({ type: 'server_success', orderId: String(second._id) }),
    1,
    '第二笔必须在本轮被补出'
  );
  assert.equal(
    await AttributionEvent.countDocuments({ type: 'server_success', orderId: String(third._id) }),
    0,
    'limit=1 本轮不得越批补第三笔'
  );

  const run2 = await attribution.compensateMissingAttribution({ limit: 1 });
  assert.equal(run2.missingOrders, 1, JSON.stringify(run2));
  assert.equal(
    await AttributionEvent.countDocuments({ type: 'server_success', orderId: String(third._id) }),
    1,
    '第三笔必须在再跑一轮后补齐'
  );

  const run3 = await attribution.compensateMissingAttribution({ limit: 1 });
  assert.equal(run3.missingOrders, 0, '全部补齐后不得再报缺失');
});

test('并发补偿同一业务键：数据库只新增一条且汇总只计一次', async () => {
  const user = await makeUser('race');
  // 先清空历史缺失，保证本轮扫描面只有本用例订单
  await attribution.compensateMissingAttribution({ limit: 500 });
  const order = await makeOrder(user, { amountMinor: 4444 });

  const [a, b] = await Promise.all([
    attribution.compensateMissingAttribution({ limit: 10 }),
    attribution.compensateMissingAttribution({ limit: 10 }),
  ]);
  assert.equal(
    await AttributionEvent.countDocuments({ type: 'server_success', orderId: String(order._id) }),
    1,
    '并发补偿只能落一条'
  );
  assert.equal(a.missingOrders + b.missingOrders, 2, '两个响应都应扫到该缺失单');
  const created = a.compensatedOrders + b.compensatedOrders;
  const duplicates = (a.duplicateOrders || 0) + (b.duplicateOrders || 0);
  assert.equal(created, 1, `两个响应合计只能计一次新增，实际 ${JSON.stringify([a, b])}`);
  assert.ok(duplicates >= 1, '幂等命中必须单独计数，不得计入新增');
});

test('报价 1000 USD、已证实扣 900 CAD：出具 900 CAD 且报告无差异', async () => {
  const user = await makeUser('charged');
  const order = await makeOrder(user, {
    amountMinor: 1000,
    currency: 'usd',
    charged: 900,
    chargedCurrency: 'cad',
  });

  await attribution.attributeOrderSuccess(order);
  const rows = await AttributionEvent.find({
    type: 'server_success',
    orderId: String(order._id),
  }).lean();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].amountMinor, 900, '归因必须按已证实扣金额出具');
  assert.equal(rows[0].currencyCode, 'cad', '归因必须按已证实扣币种出具');

  const report = await attribution.attributionLedgerReport();
  assert.equal(
    report.orders.mismatches.filter((m) => m.orderId === String(order._id)).length,
    0,
    JSON.stringify(report.orders.mismatches)
  );
  assert.equal(
    report.orders.missing.filter((m) => m.orderId === String(order._id)).length,
    0,
    '实收口径正确不得报缺失'
  );

  const summary = await attribution.revenueByChannel();
  const cad = summary.byChannel.find((r) => r.currencyCode === 'cad');
  assert.ok(cad, '汇总必须出现 CAD 渠道行');
  assert.equal(cad.grossMinor, 900);
  assert.equal(cad.netMinor, 900);
  assert.equal(summary.orders.grossMinorByCurrency.cad, 900);
  assert.deepEqual(summary.mismatches, [], JSON.stringify(summary.mismatches));
});

test('错币种退款在台账报告中可见', async () => {
  const user = await makeUser('badcur');
  const order = await makeOrder(user, { amountMinor: 1000, currency: 'usd' });
  await attribution.attributeOrderSuccess(order);

  // 订单实收 USD，退款记录却是 CAD：报告必须标出而不是静默接受
  const refund = await seedSucceededRefund(order, { amountMinor: 200, currency: 'cad' });
  await attribution.compensateMissingAttribution({ limit: 10 });

  const report = await attribution.attributionLedgerReport();
  const hit = report.refunds.mismatches.find((m) => m.refundId === String(refund._id));
  assert.ok(hit, JSON.stringify(report.refunds.mismatches));
  assert.equal(hit.reason, 'currency-mismatch');
});

test('跨日迟到补偿按业务时间落入原历史窗口', async () => {
  const user = await makeUser('late');
  const day = new Date('2026-12-01T10:00:00.000Z');
  const order = await makeOrder(user, { amountMinor: 7777, businessDate: day });

  // 补偿在次日执行：事件必须携带原业务时间，报告按业务窗口配对
  await attribution.compensateMissingAttribution({ limit: 10 });
  const rows = await AttributionEvent.find({
    type: 'server_success',
    orderId: String(order._id),
  }).lean();
  assert.equal(rows.length, 1);
  assert.ok(
    Math.abs(new Date(rows[0].ts).getTime() - day.getTime()) < 1000,
    `事件时间应回溯到业务日，实际 ${rows[0].ts}`
  );

  const window = await attribution.attributionLedgerReport({
    startAt: new Date('2026-12-01T00:00:00.000Z'),
    endAt: new Date('2026-12-01T23:59:59.999Z'),
  });
  assert.equal(
    window.orders.missing.filter((m) => m.orderId === String(order._id)).length,
    0,
    '迟到补偿必须按业务时间计入原窗口'
  );
});

test('两笔部分退款的实退合计与净额在数据库及 API 汇总一致', async () => {
  const user = await makeUser('partial');
  const day = new Date('2026-12-03T09:00:00.000Z');
  const order = await makeOrder(user, { amountMinor: 1000, businessDate: day });
  await attribution.attributeOrderSuccess(order);
  const r1 = await seedSucceededRefund(order, { amountMinor: 200, succeededAt: day });
  const r2 = await seedSucceededRefund(order, { amountMinor: 300, succeededAt: day });

  const run = await attribution.compensateMissingAttribution({ limit: 10 });
  assert.equal(run.missingRefunds, 2, JSON.stringify(run));
  assert.equal(run.compensatedRefunds, 2, JSON.stringify(run));

  const refundRows = await AttributionEvent.find({
    type: 'refund',
    conversionKey: { $in: [String(r1._id), String(r2._id)] },
  }).lean();
  assert.equal(refundRows.length, 2);
  const dbRefunded = refundRows.reduce((sum, r) => sum + Number(r.amountMinor), 0);
  assert.equal(dbRefunded, 500, '库内实退合计必须为 500');

  const summary = await attribution.revenueByChannel({
    startAt: new Date('2026-12-03T00:00:00.000Z'),
    endAt: new Date('2026-12-03T23:59:59.999Z'),
  });
  const usd = summary.byChannel.find((r) => r.currencyCode === 'usd');
  assert.ok(usd, '汇总必须出现 USD 行');
  assert.equal(usd.successCount, 1);
  assert.equal(usd.refundCount, 2);
  assert.equal(usd.grossMinor, 1000);
  assert.equal(usd.refundedMinor, 500);
  assert.equal(usd.netMinor, 500, 'API 汇总净额必须与库内一致');

  const report = await attribution.attributionLedgerReport({
    startAt: new Date('2026-12-03T00:00:00.000Z'),
    endAt: new Date('2026-12-03T23:59:59.999Z'),
  });
  assert.equal(report.refunds.total, 2);
  assert.equal(report.refunds.attributed, 2, JSON.stringify(report.refunds));
});
