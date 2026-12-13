'use strict';

const mongoose = require('mongoose');

/**
 * L46 归因与收入核对服务。
 *
 * - recordEvent：以 eventId 幂等落库（浏览器重试/服务端重投只记一次）；
 *   server_success / refund 另按 conversionKey 去重，避免同单同类转化重复计收入。
 * - attributeOrderSuccess：服务端成功转化，渠道继承该用户最近一次落地/下单事件。
 * - attributeRefund：退款转化，渠道继承原订单的成功转化。
 * - revenueByChannel：按渠道+币种汇总毛收/退款/净额，并与 Order 实收逐单核对，
 *   金额或订单缺失进入 mismatches（不静默吞差异）。
 */

const AttributionEvent = require('../models/AttributionEvent');
const Order = require('../models/Order');
const RefundRecord = require('../models/RefundRecord');

const MAX_EVENT_ID = 128;
const MAX_CHANNEL_FIELD = 64;
// L84：订单渠道归属有效时间窗；窗外旧落地不再继承，按 direct 归因。
const ATTRIBUTION_WINDOW_DAYS = 30;

function emptyChannel() {
  return { source: '', medium: '', campaign: '' };
}

function sanitizeText(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function sanitizeChannel(input) {
  const src = input && typeof input === 'object' ? input : {};
  return {
    source: sanitizeText(src.source, MAX_CHANNEL_FIELD),
    medium: sanitizeText(src.medium, MAX_CHANNEL_FIELD),
    campaign: sanitizeText(src.campaign, MAX_CHANNEL_FIELD),
  };
}

function normalizeCurrency(value) {
  return sanitizeText(value, 8).toLowerCase();
}

function validDate(value) {
  if (value == null || value === '') return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** 业务发生时间：成交/退款成功时间优先，其次更新时间与创建时间。 */
function businessTimeOf(doc) {
  return (
    validDate(doc?.succeededAt) ||
    validDate(doc?.updatedAt) ||
    validDate(doc?.createdAt) ||
    null
  );
}

function chargedAmountOf(order) {
  const charged = Number(order?.chargedAmountMinor);
  if (Number.isFinite(charged) && charged > 0) return charged;
  return Number(order?.amountMinor || 0);
}

/** 实扣币种优先；旧订单未回填时跟随报价币种。 */
function chargedCurrencyOf(order) {
  const hasCharged = Number(order?.chargedAmountMinor) > 0;
  return hasCharged
    ? normalizeCurrency(order?.chargedCurrencyCode || order?.currencyCode)
    : normalizeCurrency(order?.currencyCode);
}

/**
 * 幂等记录一条归因事件。
 * @returns {Promise<{record:object, duplicate:boolean, reason?:string}>}
 */
async function recordEvent({
  eventId,
  type,
  userId = null,
  channel = {},
  orderId = null,
  conversionKey = null,
  amountMinor = null,
  currencyCode = '',
  occurredAt = null,
}) {
  const id = sanitizeText(eventId, MAX_EVENT_ID);
  if (!id) throw new Error('eventId is required');
  if (!AttributionEvent.ATTRIBUTION_TYPES.includes(type)) {
    throw new Error(`Unsupported attribution type: ${type}`);
  }

  const existing = await AttributionEvent.findOne({ eventId: id }).lean();
  if (existing) return { record: existing, duplicate: true, reason: 'duplicate-event-id' };

  // 服务端转化按业务键去重：同订单成功、同退款单只能各记一条
  if (AttributionEvent.CONVERSION_TYPES.has(type) && conversionKey) {
    const dup = await AttributionEvent.findOne({
      conversionKey: String(conversionKey),
      type,
    }).lean();
    if (dup) return { record: dup, duplicate: true, reason: 'duplicate-conversion' };
  }

  const occurred = validDate(occurredAt);
  const doc = {
    eventId: id,
    type,
    userId: userId || null,
    channel: sanitizeChannel(channel),
    orderId: orderId == null || orderId === '' ? null : String(orderId),
    conversionKey:
      conversionKey == null || conversionKey === '' ? null : String(conversionKey),
    amountMinor:
      amountMinor === null || amountMinor === undefined || amountMinor === ''
        ? null
        : Math.floor(Number(amountMinor)),
    currencyCode: normalizeCurrency(currencyCode),
    ...(occurred ? { ts: occurred } : {}),
  };

  try {
    const created = await AttributionEvent.create(doc);
    return { record: created, duplicate: false };
  } catch (err) {
    // 并发下 unique 竞争：eventId 或 conversionKey 命中已有记录都按重复处理
    if (err && (err.code === 11000 || err.code === 11001)) {
      const raced = await AttributionEvent.findOne({ eventId: id }).lean();
      if (raced) return { record: raced, duplicate: true, reason: 'duplicate-event-id' };
      const conv =
        conversionKey != null && conversionKey !== ''
          ? await AttributionEvent.findOne({ conversionKey: String(conversionKey), type }).lean()
          : null;
      if (conv) return { record: conv, duplicate: true, reason: 'duplicate-conversion' };
    }
    throw err;
  }
}

/** 该用户最近一次落地/下单事件的渠道（无则空渠道，归因为 direct）。 */
async function lastChannelForUser(userId, { before = new Date(), windowDays = ATTRIBUTION_WINDOW_DAYS } = {}) {
  if (!userId) return emptyChannel();
  const end = new Date(before);
  const since = new Date(end.getTime() - Math.max(0, Number(windowDays) || 0) * 86_400_000);
  const doc = await AttributionEvent.findOne({
    userId,
    type: { $in: ['landing', 'order'] },
    ts: { $gte: since, $lte: end },
  })
    .sort({ ts: -1 })
    .lean();
  return doc ? sanitizeChannel(doc.channel) : emptyChannel();
}

/** 服务端成功转化（webhook 履约后调用）。以已证实的实扣金额与币种为准。 */
async function attributeOrderSuccess(order) {
  if (!order || !order._id) throw new Error('Order is required');
  const channel = await lastChannelForUser(order.user);
  return recordEvent({
    eventId: `srv_${order.paymentIntentId || order._id}`,
    type: 'server_success',
    userId: order.user || null,
    channel,
    orderId: String(order._id),
    conversionKey: String(order._id),
    amountMinor: chargedAmountOf(order),
    currencyCode: chargedCurrencyOf(order),
    occurredAt: businessTimeOf(order),
  });
}

/** 退款转化（网关成功退款后调用），渠道继承原订单成功归因；金额随退款记录。 */
async function attributeRefund(refund, { order = null } = {}) {
  if (!refund || !refund._id) throw new Error('Refund is required');
  let channel = emptyChannel();
  const existing = await AttributionEvent.findOne({
    orderId: String(refund.orderId),
    type: 'server_success',
  }).lean();
  if (existing) channel = sanitizeChannel(existing.channel);

  return recordEvent({
    eventId: `rfd_${refund._id}`,
    type: 'refund',
    userId: refund.userId || (order && order.user) || null,
    channel,
    orderId: refund.orderId == null ? null : String(refund.orderId),
    conversionKey: String(refund._id),
    amountMinor: refund.amountMinor,
    currencyCode: refund.currencyCode || (order && order.currencyCode) || '',
    occurredAt: businessTimeOf(refund),
  });
}

function buildRange(startAt, endAt, field = 'createdAt') {
  const range = {};
  const s = startAt ? new Date(startAt) : null;
  const e = endAt ? new Date(endAt) : null;
  if (s && !Number.isNaN(s.getTime())) range.$gte = s;
  if (e && !Number.isNaN(e.getTime())) range.$lte = e;
  return Object.keys(range).length ? { [field]: range } : {};
}

/**
 * L98：业务/单据时间窗：有 succeededAt（成交/退款成功）的按其配对，
 * 旧数据（无该字段）回退到 createdAt，避免迁移期漏配。
 */
function buildBusinessRange(startAt, endAt) {
  const range = buildRange(startAt, endAt);
  if (!range.createdAt) return {};
  return {
    $or: [
      { succeededAt: range.createdAt },
      { succeededAt: null, createdAt: range.createdAt },
    ],
  };
}

/**
 * 渠道收入汇总并与订单实收核对。
 * @returns {{byChannel:Array, orders:object, mismatches:Array, generatedAt:string}}
 */
async function revenueByChannel({ startAt = null, endAt = null } = {}) {
  // L98：按业务时间（ts）配对历史窗口，迟到补偿不会因执行日漂移出窗。
  const range = buildRange(startAt, endAt, 'ts');
  const [success, refunds] = await Promise.all([
    AttributionEvent.find({ type: 'server_success', ...range }).lean(),
    AttributionEvent.find({ type: 'refund', ...range }).lean(),
  ]);

  const rows = new Map();
  const ensureRow = (doc, kind) => {
    const key = [
      sanitizeText(doc.channel?.source, MAX_CHANNEL_FIELD) || '(direct)',
      sanitizeText(doc.channel?.medium, MAX_CHANNEL_FIELD) || '',
      sanitizeText(doc.channel?.campaign, MAX_CHANNEL_FIELD) || '',
      normalizeCurrency(doc.currencyCode) || 'unknown',
    ].join('|');
    if (!rows.has(key)) {
      rows.set(key, {
        source: sanitizeText(doc.channel?.source, MAX_CHANNEL_FIELD) || '(direct)',
        medium: sanitizeText(doc.channel?.medium, MAX_CHANNEL_FIELD),
        campaign: sanitizeText(doc.channel?.campaign, MAX_CHANNEL_FIELD),
        currencyCode: normalizeCurrency(doc.currencyCode) || 'unknown',
        successCount: 0,
        refundCount: 0,
        grossMinor: 0,
        refundedMinor: 0,
        netMinor: 0,
      });
    }
    const row = rows.get(key);
    if (kind === 'success') {
      row.successCount += 1;
      row.grossMinor += Math.max(0, Math.floor(Number(doc.amountMinor) || 0));
    } else {
      row.refundCount += 1;
      row.refundedMinor += Math.max(0, Math.floor(Number(doc.amountMinor) || 0));
    }
    row.netMinor = row.grossMinor - row.refundedMinor;
    return row;
  };

  for (const doc of success) ensureRow(doc, 'success');
  for (const doc of refunds) ensureRow(doc, 'refund');

  // 与 Order 实收逐单核对（仅覆盖已归因订单）
  const orderIds = [...new Set(success.map((d) => d.orderId).filter(Boolean))];
  const orders = orderIds.length
    ? await Order.find({ _id: { $in: orderIds } }).lean()
    : [];
  const orderMap = new Map(orders.map((o) => [String(o._id), o]));
  const grossByCurrency = {};
  const mismatches = [];

  for (const doc of success) {
    const order = orderMap.get(String(doc.orderId));
    if (!order) {
      mismatches.push({
        orderId: String(doc.orderId),
        reason: 'order-missing',
        eventAmountMinor: doc.amountMinor,
      });
      continue;
    }
    const cur = chargedCurrencyOf(order) || 'unknown';
    const expectedMinor = chargedAmountOf(order);
    grossByCurrency[cur] = (grossByCurrency[cur] || 0) + Math.max(0, Math.floor(expectedMinor));
    if (Math.floor(expectedMinor) !== Math.floor(Number(doc.amountMinor))) {
      mismatches.push({
        orderId: String(doc.orderId),
        reason: 'amount-mismatch',
        eventAmountMinor: doc.amountMinor,
        orderAmountMinor: expectedMinor,
      });
    } else if (normalizeCurrency(doc.currencyCode) && normalizeCurrency(doc.currencyCode) !== cur) {
      mismatches.push({
        orderId: String(doc.orderId),
        reason: 'currency-mismatch',
        eventCurrencyCode: doc.currencyCode,
        orderCurrencyCode: order.chargedCurrencyCode || order.currencyCode,
      });
    }
  }

  const byChannel = [...rows.values()].sort(
    (a, b) =>
      b.netMinor - a.netMinor ||
      b.grossMinor - a.grossMinor ||
      a.source.localeCompare(b.source)
  );

  return {
    byChannel,
    orders: { count: orders.length, grossMinorByCurrency: grossByCurrency },
    mismatches,
    generatedAt: new Date().toISOString(),
  };
}

const REFUND_ATTRIBUTION_TYPES = new Set(['server_success', 'refund']);

function grossOfOrder(order) {
  return chargedAmountOf(order);
}

const SCAN_BATCH_SIZE = 50;
const SCAN_MAX_DOCUMENTS = 2000;

/**
 * L98：按稳定业务顺序分批扫描，只返回真正未被覆盖的前 limit 条。
 * 旧实现先 limit 再过滤，已覆盖记录会堵住后续漏项。
 * exhausted=true 表示候选池已扫完；false 表示达到扫描上限、可能仍有漏项未扫。
 */
async function scanMissingDocuments({ model, query, sort, limit, keyOf, coveredKeysOf }) {
  const missing = [];
  let scanned = 0;
  let offset = 0;
  let exhausted = false;
  while (missing.length < limit && scanned < SCAN_MAX_DOCUMENTS) {
    const size = Math.min(SCAN_BATCH_SIZE, SCAN_MAX_DOCUMENTS - scanned);
    const rows = await model.find(query).sort(sort).skip(offset).limit(size).lean();
    if (!rows.length) {
      exhausted = true;
      break;
    }
    scanned += rows.length;
    offset += rows.length;
    const keys = rows.map((row) => String(keyOf(row)));
    const covered = await coveredKeysOf(keys);
    for (let i = 0; i < rows.length && missing.length < limit; i += 1) {
      if (!covered.has(keys[i])) missing.push(rows[i]);
    }
    if (rows.length < size) {
      exhausted = true;
      break;
    }
  }
  return { rows: missing, scanned, exhausted };
}

/** 未归因的成功订单（currencyProven；status success/refunded 均视为已收款）。 */
async function ordersMissingSuccess(limit) {
  return scanMissingDocuments({
    model: Order,
    query: { currencyProven: true, status: { $in: ['success', 'refunded'] } },
    sort: { createdAt: 1, _id: 1 },
    limit,
    keyOf: (order) => order._id,
    coveredKeysOf: async (ids) => {
      const covered = await AttributionEvent.find(
        { type: 'server_success', orderId: { $in: ids } },
        { orderId: 1 }
      ).lean();
      return new Set(covered.map((r) => String(r.orderId)));
    },
  });
}

/** 未归因的成功退款。 */
async function refundsMissingAttribution(limit) {
  return scanMissingDocuments({
    model: RefundRecord,
    query: { status: 'succeeded' },
    sort: { createdAt: 1, _id: 1 },
    limit,
    keyOf: (record) => record._id,
    coveredKeysOf: async (ids) => {
      const covered = await AttributionEvent.find(
        { type: 'refund', conversionKey: { $in: ids } },
        { conversionKey: 1 }
      ).lean();
      return new Set(covered.map((r) => String(r.conversionKey)));
    },
  });
}

/**
 * L84：服务端转化缺失补偿。仅针对 server_success / refund 两类服务端事实，
 * 不触碰浏览器事件（landing/play/paywall/order 由浏览器队列自行补发）。
 * eventId/conversionKey 幂等，重复执行只记一次；失败只登记不抛出。
 * L98：区分本次新增、已存在（幂等命中）、失败；并报告扫描量与是否扫完。
 */
async function compensateMissingAttribution({ limit = 200 } = {}) {
  const max = Math.max(1, Math.min(500, Math.floor(Number(limit) || 200)));
  const summary = {
    missingOrders: 0,
    compensatedOrders: 0,
    duplicateOrders: 0,
    failedOrders: 0,
    scannedOrders: 0,
    completeOrders: true,
    missingRefunds: 0,
    compensatedRefunds: 0,
    duplicateRefunds: 0,
    failedRefunds: 0,
    scannedRefunds: 0,
    completeRefunds: true,
    failures: [],
  };

  const orderScan = await ordersMissingSuccess(max);
  summary.scannedOrders = orderScan.scanned;
  summary.completeOrders = orderScan.exhausted;
  for (const order of orderScan.rows) {
    summary.missingOrders += 1;
    try {
      const result = await attributeOrderSuccess(order);
      if (result.duplicate) summary.duplicateOrders += 1;
      else summary.compensatedOrders += 1;
    } catch (err) {
      summary.failedOrders += 1;
      summary.failures.push({ kind: 'order', id: String(order._id), error: err.message });
    }
  }

  const refundScan = await refundsMissingAttribution(max);
  summary.scannedRefunds = refundScan.scanned;
  summary.completeRefunds = refundScan.exhausted;
  for (const record of refundScan.rows) {
    summary.missingRefunds += 1;
    try {
      const order = (await Order.findById(record.orderId).lean()) || null;
      const result = await attributeRefund(record, { order });
      if (result.duplicate) summary.duplicateRefunds += 1;
      else summary.compensatedRefunds += 1;
    } catch (err) {
      summary.failedRefunds += 1;
      summary.failures.push({ kind: 'refund', id: String(record._id), error: err.message });
    }
  }

  return summary;
}

/**
 * L84：归因台账与财务事实核对报告。
 * - 缺失：已收款订单/已退款无对应服务端转化；
 * - 不一致：金额或币种与订单报价、退款记录不符；
 * - 未知历史：转化指向不存在或不匹配的订单/退款。
 */
async function attributionLedgerReport({ startAt = null, endAt = null } = {}) {
  // L98：订单/退款记录按业务时间（succeededAt，旧数据回退 createdAt）筛选，
  // 服务端转化事件按业务时间（ts）配对，迟到补偿不会因执行日漂移出窗。
  const orderRange = buildBusinessRange(startAt, endAt);
  const eventRange = buildRange(startAt, endAt, 'ts');
  const orders = await Order.find({
    currencyProven: true,
    status: { $in: ['success', 'refunded'] },
    ...orderRange,
  }).lean();
  const orderRows = await AttributionEvent.find({ type: 'server_success', ...eventRange }).lean();

  const orderMissing = [];
  const orderMismatches = [];
  const byOrderId = new Map(orderRows.map((r) => [String(r.orderId), r]));
  for (const order of orders) {
    const row = byOrderId.get(String(order._id));
    const expectedMinor = grossOfOrder(order);
    const expectedCurrency = chargedCurrencyOf(order);
    if (!row) {
      orderMissing.push({
        orderId: String(order._id),
        amountMinor: expectedMinor,
        currencyCode: expectedCurrency,
      });
      continue;
    }
    const eventMinor = Math.floor(Number(row.amountMinor));
    const eventCurrency = normalizeCurrency(row.currencyCode);
    if (eventMinor !== Math.floor(expectedMinor)) {
      orderMismatches.push({
        orderId: String(order._id),
        reason: 'amount-mismatch',
        eventAmountMinor: row.amountMinor,
        orderAmountMinor: expectedMinor,
      });
    } else if (eventCurrency && eventCurrency !== expectedCurrency) {
      orderMismatches.push({
        orderId: String(order._id),
        reason: 'currency-mismatch',
        eventCurrencyCode: row.currencyCode,
        orderCurrencyCode: order.chargedCurrencyCode || order.currencyCode,
      });
    }
  }

  const refundQuery = { status: 'succeeded', ...orderRange };
  const refunds = await RefundRecord.find(refundQuery).lean();
  const refundRows = await AttributionEvent.find({ type: 'refund', ...eventRange }).lean();
  const refundByConv = new Map(refundRows.map((r) => [String(r.conversionKey), r]));
  const refundMissing = [];
  const refundMismatches = [];

  // 退款必须与原订单实收币种一致；错币种退款需在报告中可见而不是静默接受。
  const refundOrderIds = [...new Set(refunds.map((r) => String(r.orderId)).filter(Boolean))];
  const refundOrders = refundOrderIds.length
    ? await Order.find({ _id: { $in: refundOrderIds } }, { _id: 1, amountMinor: 1, chargedAmountMinor: 1, currencyCode: 1, chargedCurrencyCode: 1 }).lean()
    : [];
  const refundOrderMap = new Map(refundOrders.map((o) => [String(o._id), o]));

  for (const refund of refunds) {
    const row = refundByConv.get(String(refund._id));
    const refundCurrency = normalizeCurrency(refund.currencyCode);
    const order = refundOrderMap.get(String(refund.orderId));
    const orderCurrency = order ? chargedCurrencyOf(order) : '';
    const orderCurrencyBad =
      Boolean(refundCurrency && orderCurrency && refundCurrency !== orderCurrency);
    if (!row) {
      refundMissing.push({
        refundId: String(refund._id),
        orderId: String(refund.orderId),
        amountMinor: refund.amountMinor,
        currencyCode: refund.currencyCode,
      });
      continue;
    }
    if (Math.floor(Number(row.amountMinor)) !== Math.floor(Number(refund.amountMinor))) {
      refundMismatches.push({
        refundId: String(refund._id),
        orderId: String(refund.orderId),
        reason: 'amount-mismatch',
        eventAmountMinor: row.amountMinor,
        refundAmountMinor: refund.amountMinor,
      });
    } else if (orderCurrencyBad) {
      refundMismatches.push({
        refundId: String(refund._id),
        orderId: String(refund.orderId),
        reason: 'currency-mismatch',
        orderCurrencyCode: order.currencyCode,
        refundCurrencyCode: refund.currencyCode,
      });
    } else if (
      normalizeCurrency(row.currencyCode) &&
      refundCurrency &&
      normalizeCurrency(row.currencyCode) !== refundCurrency
    ) {
      refundMismatches.push({
        refundId: String(refund._id),
        orderId: String(refund.orderId),
        reason: 'currency-mismatch',
        eventCurrencyCode: row.currencyCode,
        refundCurrencyCode: refund.currencyCode,
      });
    }
  }

  // 未知历史：转化指向的订单/退款在任何时间窗内都不存在
  const knownOrderIds = new Set(orders.map((o) => String(o._id)));
  const candidateOrderIds = [
    ...new Set(orderRows.map((r) => String(r.orderId)).filter((id) => !knownOrderIds.has(id))),
  ];
  const objectIdLike = candidateOrderIds.filter((id) => mongoose.Types.ObjectId.isValid(id));
  const extraOrders = objectIdLike.length
    ? await Order.find({ _id: { $in: objectIdLike } }, { _id: 1 }).lean()
    : [];
  const existingOrderIds = new Set([
    ...knownOrderIds,
    ...extraOrders.map((o) => String(o._id)),
  ]);

  const unknownEvents = [];
  for (const row of orderRows) {
    if (!existingOrderIds.has(String(row.orderId))) {
      unknownEvents.push({
        eventId: row.eventId,
        type: row.type,
        orderId: String(row.orderId),
        reason: 'order-missing',
      });
    }
  }
  for (const row of refundRows) {
    const convId = String(row.conversionKey || '');
    if (!convId || !mongoose.Types.ObjectId.isValid(convId)) continue;
    if (!refunds.some((r) => String(r._id) === convId)) {
      const refundExists = await RefundRecord.exists({ _id: convId });
      if (!refundExists) {
        unknownEvents.push({
          eventId: row.eventId,
          type: row.type,
          orderId: String(row.orderId),
          reason: 'refund-missing',
        });
      }
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    orders: {
      total: orders.length,
      attributed: orders.length - orderMissing.length,
      missing: orderMissing,
      mismatches: orderMismatches,
    },
    refunds: {
      total: refunds.length,
      attributed: refunds.length - refundMissing.length,
      missing: refundMissing,
      mismatches: refundMismatches,
    },
    unknownEvents,
  };
}

/**
 * L84：存量重复 conversionKey 迁移——同键同类型仅保留最早一条，删除其余，
 * 然后重建唯一约束。可重复执行；若清理后仍冲突，syncIndexes 会如实抛错。
 */
async function migrateAttributionDedup() {
  const groups = await AttributionEvent.aggregate([
    {
      $match: {
        conversionKey: { $type: 'string', $ne: '' },
        type: { $in: [...REFUND_ATTRIBUTION_TYPES] },
      },
    },
    {
      $group: {
        _id: { conversionKey: '$conversionKey', type: '$type' },
        count: { $sum: 1 },
      },
    },
    { $match: { count: { $gt: 1 } } },
  ]);

  let removed = 0;
  for (const group of groups) {
    const rows = await AttributionEvent.find({
      conversionKey: group._id.conversionKey,
      type: group._id.type,
    })
      .sort({ createdAt: 1, _id: 1 })
      .lean();
    const dropIds = rows.slice(1).map((r) => r._id);
    if (dropIds.length) {
      await AttributionEvent.deleteMany({ _id: { $in: dropIds } });
      removed += dropIds.length;
    }
  }

  await AttributionEvent.syncIndexes();
  return { duplicateGroups: groups.length, removed };
}

module.exports = {
  ATTRIBUTION_WINDOW_DAYS,
  recordEvent,
  attributeOrderSuccess,
  attributeRefund,
  lastChannelForUser,
  revenueByChannel,
  sanitizeChannel,
  emptyChannel,
  compensateMissingAttribution,
  attributionLedgerReport,
  migrateAttributionDedup,
};
