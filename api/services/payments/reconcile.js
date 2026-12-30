'use strict';

/**
 * L27 退款、拒付与财务对账。
 *
 * - RefundRecord：每笔退款一条，idempotencyKey 唯一；完整/部分退款累计不得超过可退金额。
 *   金币订单按退款比例扣回已发金币（L17 账本 debitCoins，bizKey 幂等）；VIP 无法自动回收
 *   已消费权益，转人工复核。
 * - DisputeRecord：拒付事件/人工登记共用台账；open/lost 保守冲减实收，won 不计损失；
 *   lost 时按 dispute-clawback:<disputeId> 扣回金币（与退款相互独立、各自幂等）。
 * - ReconcileReview：自动与人工复核留痕。
 * - financialSummary / dailyReconciliation：按币种汇总实收、退款、拒付与净额，
 *   并支持与模拟网关账单逐意图核对，输出差异报告（JSON / CSV）。
 */

const Order = require('../../models/Order');
const CoinHistory = require('../../models/CoinHistory');
const RefundRecord = require('../../models/RefundRecord');
const DisputeRecord = require('../../models/DisputeRecord');
const ReconcileReview = require('../../models/ReconcileReview');
const { debitCoins, LEDGER_FIX_TYPE } = require('../ledger');
const { revokeVipForRefund } = require('../vip-policy');
const { resolveRefundAdapter, describeRefund } = require('./refund-gateway');
// L46：退款转化归因（失败不改变退款结果）
const attribution = require('../attribution');
const { logger } = require('../../lib/logger');

const DISPUTE_EVENT_TYPES = [
  'charge.dispute.created',
  'charge.dispute.updated',
  'charge.dispute.closed',
];
// 未裁决或败诉的拒付都从实收中保守扣除；胜诉恢复
const DISPUTE_LOSS_STATUSES = ['open', 'lost'];
const RECOGNIZED_ORDER_STATUSES = ['success', 'refunded'];
// L70：申请中与网关受理中的退款占用可退额度，但尚未实退、不得扣减权益。
const REFUND_IN_FLIGHT_STATUSES = ['requested', 'processing'];

function isDisputeEventType(type) {
  return DISPUTE_EVENT_TYPES.includes(type);
}

async function creditedCoinsForIntent(paymentIntentId) {
  const row = await CoinHistory.findOne({ bizKey: `coin-purchase:${paymentIntentId}` }).lean();
  return row ? Math.abs(Number(row.coin || 0)) : 0;
}

async function refundTotals(paymentIntentId) {
  const rows = await RefundRecord.find({
    paymentIntentId: String(paymentIntentId),
    status: 'succeeded',
  }).lean();
  return rows.reduce((sum, r) => sum + Number(r.amountMinor || 0), 0);
}

async function inFlightRefunds(paymentIntentId) {
  const rows = await RefundRecord.find({
    paymentIntentId: String(paymentIntentId),
    status: { $in: REFUND_IN_FLIGHT_STATUSES },
  }).lean();
  return rows.reduce((sum, r) => sum + Number(r.amountMinor || 0), 0);
}

async function refundableAmount(order) {
  const gross = Number(order.chargedAmountMinor || order.amountMinor || 0);
  const [refunded, inflight] = await Promise.all([
    refundTotals(order.paymentIntentId),
    inFlightRefunds(order.paymentIntentId),
  ]);
  return {
    grossMinor: gross,
    refundedMinor: refunded,
    inflightMinor: inflight,
    remainingMinor: Math.max(0, gross - refunded - inflight),
  };
}

function grossOfOrder(order) {
  return Number(order?.chargedAmountMinor || order?.amountMinor || 0);
}

/**
 * 原子预留在途退款额度；条件更新保证并发下累计不超可退金额。
 */
async function reserveRefund(order, amount) {
  // 只有同一支付意图的成交订单才允许预留。旧成交订单缺少实扣时可回退到报价。
  const claimed = await Order.findOneAndUpdate(
    {
      _id: order._id,
      paymentIntentId: order.paymentIntentId,
      status: 'success',
      $expr: {
        $lte: [
          { $add: [{ $ifNull: ['$refundReservedMinor', 0] }, amount] },
          {
            $cond: {
              if: { $gt: [{ $ifNull: ['$chargedAmountMinor', 0] }, 0] },
              then: '$chargedAmountMinor',
              else: { $ifNull: ['$amountMinor', 0] },
            },
          },
        ],
      },
    },
    { $inc: { refundReservedMinor: amount } }
  ).lean();
  return !!claimed;
}

async function releaseRefundReservation(orderId, amount) {
  await Order.updateOne(
    { _id: orderId, refundReservedMinor: { $gte: Math.max(0, Math.floor(amount)) } },
    { $inc: { refundReservedMinor: -Math.floor(amount) } }
  );
}

// 同一幂等键重试可能返回同一网关退款号，按申请时间隔离迟到的上一轮查询。
function inFlightAttempt(record) {
  return { _id: record._id, status: { $in: REFUND_IN_FLIGHT_STATUSES }, requestedAt: record.requestedAt ?? null };
}

async function latestRefundResult(record) {
  const refund = await RefundRecord.findById(record._id).lean();
  if (!refund) throw new Error('Refund record not found');
  return { duplicate: true, refundStatus: refund.status, refund };
}

async function markRefundFailed(record, message) {
  // 同笔退款的查询结果可能并发返回。只有把本次申请转为失败的一方能释放额度。
  const failed = await RefundRecord.findOneAndUpdate(
    inFlightAttempt(record),
    {
      $set: { status: 'failed', lastError: String(message || ''), failedAt: new Date() },
      $inc: { attempts: 1 },
    },
    { returnDocument: 'after' }
  ).lean();
  if (failed) await releaseRefundReservation(failed.orderId, failed.amountMinor);
  return failed;
}

async function createReview({ subjectType, subjectId, note, operator = '' }) {
  return ReconcileReview.create({
    subjectType,
    subjectId: String(subjectId),
    note: note || '',
    operator,
  });
}

/**
 * 按比率扣回金币权益；余额不足时不透支，转人工复核。
 * 返回 { benefit, reversedMinor, review }。
 */
async function reverseCoinBenefit({ order, ratio, bizKey }) {
  const granted = await creditedCoinsForIntent(order.paymentIntentId);
  if (granted <= 0) return { benefit: 'none', reversedMinor: 0, review: null };

  const clawback = Math.floor(granted * Math.max(0, Math.min(1, ratio)));
  if (clawback <= 0) return { benefit: 'none', reversedMinor: 0, review: null };

  const debit = await debitCoins({
    userId: order.user,
    amount: clawback,
    type: LEDGER_FIX_TYPE,
    bizKey,
    memo: 'refund-clawback',
  });
  if (debit.ok) return { benefit: 'coin', reversedMinor: clawback, review: null };

  const review = await createReview({
    subjectType: 'order',
    subjectId: String(order._id),
    note: `Refund clawback failed (${debit.code || 'error'}); manual coin adjustment required`,
    operator: 'system',
  });
  return { benefit: 'manual-review', reversedMinor: 0, review };
}

function refundFailure(message, statusCode = 400) {
  const err = new Error(String(message || 'Refund failed'));
  err.statusCode = statusCode;
  return err;
}

/**
 * L70：网关已成功的退款落地——反权益并计入实退。仅由网关结果或网关查询触发，
 * 本地状态不得自行推断成功。
 */
async function settleRefundSuccess({ order, record, refundId = '', amount = null }) {
  const value = Math.floor(Number(amount ?? record.amountMinor));
  const refund = await RefundRecord.findOneAndUpdate(
    inFlightAttempt(record),
    {
      $set: {
        status: 'succeeded',
        succeededAt: new Date(),
        acceptedAt: record.acceptedAt || new Date(),
        gatewayRefundId: refundId || record.gatewayRefundId || '',
        lastError: '',
      },
      $inc: { attempts: 1 },
    },
    { returnDocument: 'after' }
  ).lean();

  // L99：并发刷新/网关回调可能已由另一路完成结算，此时不得再次反权益或写归因。
  if (!refund) return latestRefundResult(record);

  const gross = grossOfOrder(order);
  const ratio = gross > 0 ? value / gross : 0;
  let benefit = 'none';
  let reversedMinor = 0;
  let review = null;

  try {
    if (order.productType === 'coin') {
      const result = await reverseCoinBenefit({
        order,
        ratio,
        bizKey: `refund-coin:${order.paymentIntentId}:${record.idempotencyKey}`,
      });
      benefit = result.benefit;
      reversedMinor = result.reversedMinor;
      review = result.review;
    } else if (order.productType === 'vip') {
      const refundedTotal = await refundTotals(order.paymentIntentId);
      const willFullyRefund = gross > 0 && refundedTotal >= gross;
      if (willFullyRefund) {
        const revoked = await revokeVipForRefund({ userId: order.user, order, operator: record.operator });
        benefit = revoked.revoked ? 'vip-revoked' : 'vip-review';
        review = revoked.review || null;
      } else {
        benefit = 'vip-review';
        review = await createReview({
          subjectType: 'order',
          subjectId: String(order._id),
          note: 'Partial VIP refund requires manual benefit review',
          operator: record.operator,
        });
      }
    } else {
      throw refundFailure(`Unsupported product type: ${order.productType}`);
    }
  } catch (err) {
    // 钱已退，但权益回滚异常不能反向把退款判失败：转人工复核。
    benefit = 'manual-review';
    review = await createReview({
      subjectType: 'order',
      subjectId: String(order._id),
      note: `Refund succeeded but benefit reversal failed: ${err.message}`,
      operator: 'system',
    });
  }

  await RefundRecord.updateOne(
    { _id: refund._id },
    {
      $set: {
        benefitReversed: benefit,
        raw: { ...(record.raw || {}), reversedMinor, reviewId: review ? String(review._id) : '' },
      },
    }
  );
  // 在途退款只占用可退额度，订单全退必须以已成功的退款总额为准。
  if (gross > 0 && (await refundTotals(order.paymentIntentId)) >= gross) {
    await Order.updateOne({ _id: order._id }, { $set: { status: 'refunded' } });
  }

  try {
    await attribution.attributeRefund(refund, { order });
  } catch (err) {
    logger.warn('attribution_failed', 'Refund attribution failed', {
      refundId: String(refund._id),
      error: err.message,
    });
  }

  return {
    state: 'succeeded',
    refund: await RefundRecord.findById(refund._id).lean(),
    review,
  };
}

/**
 * L70：调用网关执行一笔已预留额度的退款；只有网关明确成功才反权益并计入实退。
 * processing 保持申请中且不扣权益；失败时由状态变更方释放预留。
 */
async function callRefundGateway({ order, record, adapter }) {
  const amount = Math.floor(Number(record.amountMinor));
  const raw = await adapter.createRefund({
    paymentIntentId: order.paymentIntentId,
    amount,
    currency: order.currencyCode,
    idempotencyKey: String(record.idempotencyKey || ''),
    body: {
      payment_intent: order.paymentIntentId,
      amount,
      currency: String(order.currencyCode || '').toLowerCase(),
    },
  });
  const described = describeRefund(raw);

  if (described.state === 'processing') {
    const updated = await RefundRecord.findOneAndUpdate(
      inFlightAttempt(record),
      {
        $set: {
          status: 'processing',
          acceptedAt: new Date(),
          gatewayRefundId: described.refundId || record.gatewayRefundId || '',
          lastError: '',
        },
        $inc: { attempts: 1 },
      },
      { returnDocument: 'after' }
    ).lean();
    if (!updated) return latestRefundResult(record);
    return { state: 'processing', refund: updated };
  }

  if (described.state !== 'succeeded') {
    const message = described.message || `Refund ${described.state}`;
    const refund = await markRefundFailed(record, message);
    if (!refund) return latestRefundResult(record);
    return { state: 'failed', message, refund };
  }

  return settleRefundSuccess({ order, record, refundId: described.refundId, amount });
}

function assertRefundMatchesOrder(existing, order, amount = existing.amountMinor) {
  if (
    String(existing.orderId) !== String(order._id) ||
    String(existing.userId) !== String(order.user) ||
    existing.paymentIntentId !== order.paymentIntentId ||
    existing.currencyCode !== order.currencyCode ||
    existing.amountMinor !== amount
  ) {
    throw refundFailure('Refund idempotency key does not match order or amount', 409);
  }
}

function replayRefund(existing, order, amount, operator) {
  assertRefundMatchesOrder(existing, order, amount);
  if (existing.status === 'failed') {
    return retryRefund({ record: existing, operator: operator || existing.operator });
  }
  return { duplicate: true, refund: existing };
}

// 同一进程的同键请求共用预留到建单这一段。网关调用仍由建单者单独发起。
const refundRegistrations = new Map();

/**
 * L70：申请退款。先原子预留在途额度，再写 requested 台账，最后调网关；
 * 成功才反权益并计入实退，失败/取消释放预留。同幂等键重放返回同一笔记录。
 */
async function applyRefund({
  order,
  amountMinor,
  reason = '',
  operator = '',
  idempotencyKey = '',
}) {
  if (!order || !order._id) throw new Error('Order is missing');
  if (!order.currencyProven) throw new Error('Order currency is not proven');
  const amount = Math.floor(Number(amountMinor));
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Invalid refund amount');
  if (!order.paymentIntentId) throw new Error('Order has no payment intent');

  const key = idempotencyKey || `refund:${order.paymentIntentId}:${amount}`;
  const existing = await RefundRecord.findOne({ idempotencyKey: key }).lean();
  if (existing) return replayRefund(existing, order, amount, operator);

  return submitRefundOnce({ order, amount, key, reason, operator });
}

async function submitRefundOnce({ order, amount, key, reason, operator, current }) {
  const pending = refundRegistrations.get(key);
  if (pending) {
    const { refund } = await pending;
    assertRefundMatchesOrder(refund, order, amount);
    return { duplicate: true, refund };
  }
  const registration = registerRefund({ order, amount, key, reason, operator, current });
  refundRegistrations.set(key, registration);
  try {
    const result = await registration;
    if (result.duplicate) {
      assertRefundMatchesOrder(result.refund, order, amount);
      return result;
    }
    return submitReservedRefund(order, result.refund);
  } finally {
    refundRegistrations.delete(key);
  }
}

async function registerRefund({ order, amount, key, reason, operator, current }) {
  const { remainingMinor } = await refundableAmount(order);
  // 原子预留：并发下 refundReservedMinor 累加不得超过订单金额。
  const claimed = amount <= remainingMinor && await reserveRefund(order, amount);
  if (!claimed) {
    // 首次查询后，其他进程可能已用同一键预留了全部余额并完成建单。
    const concurrent = await RefundRecord.findOne({ idempotencyKey: key }).lean();
    if (concurrent && (!current || concurrent.status !== 'failed' ||
      Number(concurrent.requestedAt ?? 0) !== Number(current.requestedAt ?? 0))) {
      return { refund: concurrent, duplicate: true };
    }
    if (amount > remainingMinor) {
      throw refundFailure(`Refund exceeds refundable amount: ${amount} > ${remainingMinor}`);
    }
    throw refundFailure('Refund exceeds refundable amount or order is no longer eligible');
  }

  if (current) return resetReservedRefund({ current, order, operator, reason });
  let record;
  try {
    record = await RefundRecord.create({
      provider: 'stripe',
      orderId: order._id,
      userId: order.user,
      paymentIntentId: order.paymentIntentId,
      amountMinor: amount,
      currencyCode: order.currencyCode,
      status: 'requested',
      reason,
      operator,
      idempotencyKey: key,
      requestedAt: new Date(),
    });
  } catch (err) {
    // L99：同键并发创建竞争——唯一索引保证只有一条台账，竞争失败方必须释放本次预留，
    // 并把既有记录（含处理中）作为同一结果返回；写入失败同理不保留无效预留。
    await releaseRefundReservation(order._id, amount);
    if (err && (err.code === 11000 || err.code === 11001)) {
      const existing = await RefundRecord.findOne({ idempotencyKey: key }).lean();
      if (existing) return { refund: existing, duplicate: true };
      throw refundFailure('Refund already exists', 409);
    }
    throw err;
  }

  return { refund: record };
}

async function submitReservedRefund(order, record) {
  const adapter = resolveRefundAdapter();
  if (!adapter) {
    await markRefundFailed(record, 'Refund gateway is not configured');
    throw refundFailure('Refund gateway is not configured', 502);
  }

  let outcome;
  try {
    outcome = await callRefundGateway({ order, record, adapter });
  } catch (err) {
    await markRefundFailed(record, err.message);
    throw refundFailure(`Refund gateway error: ${err.message}`, 502);
  }

  if (outcome.duplicate) return outcome;
  if (outcome.state === 'failed') {
    throw Object.assign(refundFailure(outcome.message, 400), { refund: outcome.refund });
  }
  if (outcome.state === 'processing') {
    return { duplicate: false, refundStatus: 'processing', refund: outcome.refund };
  }
  return { duplicate: false, refund: outcome.refund, review: outcome.review };
}

/**
 * L70：失败笔原幂等键重试：重新预留、重置为 requested、复用同一幂等键再次调网关。
 * sandbox/stub 会按幂等键返回同一笔结果；真实 Stripe 对同一 idempotencyKey 返回同一退款。
 */
async function retryRefund({ record, operator = '', reason = '' }) {
  const current = await RefundRecord.findById(record?._id).lean();
  if (!current) throw new Error('Refund record not found');
  if (current.status === 'succeeded') return { duplicate: true, refund: current };
  if (current.status === 'processing' || current.status === 'requested') {
    return { duplicate: false, refundStatus: current.status, refund: current };
  }
  if (current.status !== 'failed') {
    throw refundFailure(`Refund cannot be retried in status ${current.status}`);
  }

  const order = await Order.findById(current.orderId);
  if (!order) throw new Error('Order not found');
  if (!order.currencyProven) throw new Error('Order currency is not proven');
  assertRefundMatchesOrder(current, order);

  return submitRefundOnce({
    order, amount: Number(current.amountMinor), key: current.idempotencyKey, current, operator, reason,
  });
}

async function resetReservedRefund({ current, order, operator, reason }) {
  const reset = await RefundRecord.findOneAndUpdate(
    { _id: current._id, status: 'failed', requestedAt: current.requestedAt ?? null },
    {
      $set: {
        status: 'requested',
        lastError: '',
        failedAt: null,
        gatewayRefundId: '',
        acceptedAt: null,
        requestedAt: new Date(Math.max(Date.now(), Number(current.requestedAt ?? 0) + 1)),
        operator: operator || current.operator,
        ...(reason ? { reason } : {}),
      },
      $inc: { attempts: 1 },
    },
    { returnDocument: 'after' }
  ).lean();
  if (!reset) {
    await releaseRefundReservation(order._id, Number(current.amountMinor));
    return latestRefundResult(current);
  }

  return { refund: reset };
}

/**
 * L70：向网关查询在途退款（requested/processing）并按真实结果收敛。
 * 查询成功→反权益；仍处理中→保持；失败/取消→标记 failed 并释放预留。
 */
async function refreshRefund({ record, operator = '' }) {
  const current = await RefundRecord.findById(record?._id).lean();
  if (!current) throw new Error('Refund record not found');
  if (current.status === 'succeeded') return { duplicate: true, refund: current };
  if (current.status === 'failed') throw refundFailure('Refund already failed; use retry');

  const order = await Order.findById(current.orderId);
  if (!order) throw new Error('Order not found');
  if (!order.currencyProven) throw new Error('Order currency is not proven');
  assertRefundMatchesOrder(current, order);

  const adapter = resolveRefundAdapter();
  if (!adapter || typeof adapter.retrieveRefund !== 'function') {
    throw refundFailure('Refund gateway query is not available', 502);
  }
  const refundId = String(current.gatewayRefundId || '');
  if (!refundId) {
    return { duplicate: false, refundStatus: current.status, refund: current };
  }

  let described;
  try {
    const raw = await adapter.retrieveRefund(refundId);
    described = describeRefund(raw);
  } catch (err) {
    throw refundFailure(`Refund gateway query error: ${err.message}`, 502);
  }

  if (described.state === 'processing') {
    const updated = await RefundRecord.findOneAndUpdate(
      inFlightAttempt(current),
      { $set: { status: 'processing', lastError: '' }, $inc: { attempts: 1 } },
      { returnDocument: 'after' }
    ).lean();
    if (!updated) return latestRefundResult(current);
    return { duplicate: false, refundStatus: 'processing', refund: updated };
  }
  if (described.state !== 'succeeded') {
    const message = described.message || `Refund ${described.state}`;
    const failed = await markRefundFailed(current, message);
    if (!failed) return latestRefundResult(current);
    return { duplicate: false, refundStatus: 'failed', refund: failed };
  }

  const settled = await settleRefundSuccess({
    order,
    record: current,
    refundId: described.refundId || refundId,
  });
  if (settled.duplicate) return settled;
  return {
    duplicate: false,
    refundStatus: 'succeeded',
    refund: settled.refund,
    review: settled.review,
  };
}

async function recordDispute({
  order,
  amountMinor,
  reason = '',
  providerDisputeId = '',
  eventId = '',
  evidence = null,
  operator = '',
  idempotencyKey = '',
}) {
  if (!order || !order._id) throw new Error('Order is missing');
  const amount = Math.floor(Number(amountMinor));
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Invalid dispute amount');

  const key =
    idempotencyKey ||
    (providerDisputeId
      ? `dispute:${providerDisputeId}`
      : `dispute-manual:${order.paymentIntentId}:${amount}`);
  const duplicateBy = providerDisputeId
    ? await DisputeRecord.findOne({ providerDisputeId }).lean()
    : null;
  if (duplicateBy || (await DisputeRecord.findOne({ idempotencyKey: key }).lean())) {
    return { duplicate: true, dispute: duplicateBy };
  }

  const mismatch = Number(order.amountMinor || 0) !== amount;
  const dispute = await DisputeRecord.create({
    provider: 'stripe',
    orderId: order._id,
    userId: order.user,
    paymentIntentId: order.paymentIntentId,
    eventId,
    providerDisputeId,
    amountMinor: amount,
    currencyCode: order.currencyCode,
    reason,
    status: 'open',
    idempotencyKey: key,
    raw: evidence,
  });

  await createReview({
    subjectType: 'dispute',
    subjectId: String(dispute._id),
    note: mismatch
      ? 'Dispute amount differs from order quote; manual review required'
      : 'Dispute received; manual review required',
    operator,
  });
  return { duplicate: false, dispute };
}

async function resolveDispute({ disputeId, providerDisputeId, outcome, note = '', operator = '' }) {
  const query = disputeId ? { _id: disputeId } : { providerDisputeId };
  const dispute = await DisputeRecord.findOne(query).lean();
  if (!dispute) throw new Error('Dispute not found');
  const status = outcome === 'won' ? 'won' : outcome === 'lost' ? 'lost' : null;
  if (!status) throw new Error('Outcome must be won or lost');
  if (dispute.status === status) return { duplicate: true, dispute };

  await DisputeRecord.updateOne(
    { _id: dispute._id },
    {
      $set: {
        status,
        resolvedAt: new Date(),
        resolutionNote: note,
        operator,
      },
    }
  );

  let clawback = null;
  if (status === 'lost') {
    const order = await Order.findById(dispute.orderId).lean();
    if (order && order.productType === 'coin') {
      const result = await reverseCoinBenefit({
        order,
        ratio: 1,
        bizKey: `dispute-clawback:${dispute._id}`,
      });
      clawback = result;
    }
  }

  return {
    duplicate: false,
    dispute: await DisputeRecord.findById(dispute._id).lean(),
    clawback,
  };
}

/**
 * 处理 webhook 拒付事件（charge.dispute.*）。
 * created/updated → 登记（幂等）；closed 且状态为 won/lost → 更新为裁决结果。
 */
async function handleDisputeEvent(event) {
  const dispute = event?.data?.object || {};
  const intentId = String(dispute.payment_intent || '');
  const order = intentId ? await Order.findOne({ paymentIntentId: intentId }).lean() : null;
  if (!order) return { ignored: true, reason: 'order-not-found', eventId: event?.id || '' };

  const stage = String(dispute.status || '');
  if (stage === 'won' || stage === 'lost') {
    const resolved = await resolveDispute({
      providerDisputeId: String(dispute.id || ''),
      outcome: stage,
      note: 'Resolved from webhook event',
      operator: 'webhook',
    });
    return { ...resolved, eventId: event?.id || '', stage };
  }

  const recorded = await recordDispute({
    order,
    amountMinor: Number(dispute.amount || order.amountMinor),
    reason: String(dispute.reason || ''),
    providerDisputeId: String(dispute.id || ''),
    eventId: String(event?.id || ''),
    evidence: dispute,
    operator: 'webhook',
  });
  return { ...recorded, eventId: event?.id || '', stage: stage || 'open' };
}

function emptyCurrencyRow() {
  return {
    orderGrossMinor: 0,
    refundedMinor: 0,
    disputedMinor: 0,
    netMinor: 0,
    gatewayNetMinor: null,
    differenceMinor: null,
    orderCount: 0,
    refundCount: 0,
    disputeCount: 0,
  };
}

/**
 * 按币种汇总：实收（订单报价最小单位）- 退款 - open/lost 拒付 = 净实收。
 * 仅统计 currencyProven=true 的订单，未知币种不参与结算。
 */
async function financialSummary({ startAt = null, endAt = null, includeDaily = false } = {}) {
  const match = { currencyProven: true, status: { $in: RECOGNIZED_ORDER_STATUSES } };
  if (startAt || endAt) {
    match.createdAt = {};
    if (startAt) match.createdAt.$gte = startAt;
    if (endAt) match.createdAt.$lte = endAt;
  }
  const orders = await Order.find(match)
    .select('currencyCode paymentIntentId chargedAmountMinor amountMinor createdAt').lean();
  return summarizeOrders(orders, includeDaily);
}

async function summarizeOrders(orders, includeDaily) {
  const intents = [
    ...new Set(orders.map((o) => String(o.paymentIntentId || '')).filter(Boolean)),
  ];
  const byIntentRefund = new Map();
  const byIntentDispute = new Map();
  const byCurrency = new Map();

  const refundRows = intents.length
    ? await loadRefundRows(intents)
    : [];
  for (const row of refundRows) {
    byIntentRefund.set(row._id, row.total);
  }
  const disputeRows = intents.length
    ? await loadDisputeRows(intents)
    : [];
  for (const row of disputeRows) {
    byIntentDispute.set(row._id, row.total);
  }

  for (const order of orders) {
    const code = String(order.currencyCode || 'UNKNOWN');
    if (!byCurrency.has(code)) byCurrency.set(code, emptyCurrencyRow());
    const row = byCurrency.get(code);
    const gross = Number(order.chargedAmountMinor || order.amountMinor || 0);
    const intentKey = String(order.paymentIntentId || '');
    const refunded = intentKey ? Number(byIntentRefund.get(intentKey) || 0) : 0;
    const disputed = intentKey ? Number(byIntentDispute.get(intentKey) || 0) : 0;
    row.orderGrossMinor += gross;
    row.refundedMinor += refunded;
    row.disputedMinor += disputed;
    row.netMinor = row.orderGrossMinor - row.refundedMinor - row.disputedMinor;
    if (includeDaily && order.createdAt) {
      const day = order.createdAt.toISOString().slice(0, 10);
      if (!row.dailyNetMinor) row.dailyNetMinor = {};
      row.dailyNetMinor[day] = (row.dailyNetMinor[day] || 0) + gross - refunded - disputed;
    }
    row.orderCount += 1;
    if (refunded > 0) row.refundCount += 1;
    if (disputed > 0) row.disputeCount += 1;
  }

  return {
    byCurrency: Object.fromEntries(byCurrency),
    currencies: [...byCurrency.keys()].sort(),
    orderCount: orders.length,
  };
}

// 聚合查询单独抽出，便于测试替身与阅读
async function loadRefundRows(intents) {
  return RefundRecord.aggregate([
    { $match: { status: 'succeeded', paymentIntentId: { $in: intents } } },
    { $group: { _id: '$paymentIntentId', total: { $sum: '$amountMinor' } } },
  ]);
}

async function loadDisputeRows(intents) {
  return DisputeRecord.aggregate([
    {
      $match: {
        status: { $in: DISPUTE_LOSS_STATUSES },
        paymentIntentId: { $in: intents },
      },
    },
    { $group: { _id: '$paymentIntentId', total: { $sum: '$amountMinor' } } },
  ]);
}

/**
 * 归一化模拟网关账单：
 *  - 数组：[{paymentIntentId, currencyCode, netMinor | amountMinor+refundedMinor}]
 *  - 对象：{currencies:{USD:{netMinor}}}（仅比对币种总额）
 */
function normalizeGatewayBill(bill) {
  const intents = new Map();
  const totals = new Map();
  if (!bill) return { intents, totals };
  if (Array.isArray(bill)) {
    for (const item of bill) {
      const id = String(item.paymentIntentId || '');
      const currency = String(item.currencyCode || '').toUpperCase();
      const net = Number(
        item.netMinor != null
          ? item.netMinor
          : Number(item.amountMinor || 0) - Number(item.refundedMinor || 0)
      );
      if (!id) continue;
      intents.set(id, { currencyCode: currency, netMinor: net });
      totals.set(currency, (totals.get(currency) || 0) + net);
    }
    return { intents, totals };
  }
  if (bill.currencies && typeof bill.currencies === 'object') {
    for (const [currency, value] of Object.entries(bill.currencies)) {
      totals.set(currency.toUpperCase(), Number(value.netMinor || 0));
    }
  }
  return { intents, totals };
}

/**
 * 日终核对：按订单创建日取本地口径，与模拟网关账单逐意图比对，输出差异报告。
 */
async function dailyReconciliation({ date, gatewayBill = null } = {}) {
  const start = new Date(`${date}T00:00:00.000Z`);
  if (Number.isNaN(start.getTime())) throw new Error(`Invalid reconciliation date: ${date}`);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);

  const orders = await Order.find({
    currencyProven: true,
    status: { $in: RECOGNIZED_ORDER_STATUSES },
    createdAt: { $gte: start, $lt: end },
  }).lean();

  const intents = [
    ...new Set(orders.map((o) => String(o.paymentIntentId || '')).filter(Boolean)),
  ];
  const refundRows = intents.length ? await loadRefundRows(intents) : [];
  const disputeRows = intents.length ? await loadDisputeRows(intents) : [];
  const refundMap = new Map(refundRows.map((r) => [r._id, r.total]));
  const disputeMap = new Map(disputeRows.map((r) => [r._id, r.total]));

  const localIntents = new Map();
  const byCurrency = new Map();
  for (const order of orders) {
    const id = String(order.paymentIntentId || '');
    const code = String(order.currencyCode || 'UNKNOWN');
    const gross = Number(order.chargedAmountMinor || order.amountMinor || 0);
    const refunded = id ? Number(refundMap.get(id) || 0) : 0;
    const disputed = id ? Number(disputeMap.get(id) || 0) : 0;
    const net = gross - refunded - disputed;
    if (!localIntents.has(id)) localIntents.set(id, { currencyCode: code, netMinor: 0 });
    localIntents.get(id).netMinor += net;

    if (!byCurrency.has(code)) byCurrency.set(code, emptyCurrencyRow());
    const row = byCurrency.get(code);
    row.orderGrossMinor += gross;
    row.refundedMinor += refunded;
    row.disputedMinor += disputed;
    row.netMinor += net;
    row.orderCount += 1;
  }

  const gateway = normalizeGatewayBill(gatewayBill);
  const discrepancies = [];

  const ids = new Set([...localIntents.keys(), ...gateway.intents.keys()]);
  for (const id of ids) {
    const local = localIntents.get(id);
    const remote = gateway.intents.get(id);
    if (local && remote) {
      const diff = local.netMinor - remote.netMinor;
      if (diff !== 0) {
        discrepancies.push({
          type: 'amount_mismatch',
          paymentIntentId: id,
          currencyCode: local.currencyCode,
          localMinor: local.netMinor,
          gatewayMinor: remote.netMinor,
          message: `Net mismatch for ${id}: local=${local.netMinor} gateway=${remote.netMinor}`,
        });
      }
    } else if (local && local.netMinor !== 0) {
      discrepancies.push({
        type: 'gateway_missing',
        paymentIntentId: id,
        currencyCode: local.currencyCode,
        localMinor: local.netMinor,
        gatewayMinor: null,
        message: `Gateway bill is missing intent ${id} (local net ${local.netMinor})`,
      });
    } else if (remote && remote.netMinor !== 0) {
      discrepancies.push({
        type: 'local_missing',
        paymentIntentId: id,
        currencyCode: remote.currencyCode,
        localMinor: null,
        gatewayMinor: remote.netMinor,
        message: `Local ledger is missing intent ${id} (gateway net ${remote.netMinor})`,
      });
    }
  }

  // 网关仅提供币种总额时，按总额比对
  if (gateway.intents.size === 0 && gateway.totals.size > 0) {
    for (const [code, gatewayNet] of gateway.totals) {
      const row = byCurrency.get(code) || emptyCurrencyRow();
      const diff = row.netMinor - gatewayNet;
      if (diff !== 0) {
        discrepancies.push({
          type: 'currency_total_mismatch',
          paymentIntentId: '',
          currencyCode: code,
          localMinor: row.netMinor,
          gatewayMinor: gatewayNet,
          message: `Currency total mismatch for ${code}: local=${row.netMinor} gateway=${gatewayNet}`,
        });
      }
    }
  }

  for (const [code, row] of byCurrency) {
    const gatewayNet = gateway.totals.has(code) ? gateway.totals.get(code) : null;
    row.gatewayNetMinor = gatewayNet;
    row.differenceMinor = gatewayNet === null ? null : row.netMinor - gatewayNet;
  }

  return {
    date,
    range: { start, end },
    timezone: 'UTC',
    generatedAt: new Date(),
    status: discrepancies.length === 0 ? 'balanced' : 'mismatched',
    byCurrency: Object.fromEntries(byCurrency),
    discrepancies,
    orderCount: orders.length,
  };
}

function csvCell(value) {
  const s = value == null ? '' : String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(report) {
  const lines = [
    [
      'date',
      'currency',
      'order_gross_minor',
      'refunded_minor',
      'disputed_minor',
      'net_minor',
      'gateway_net_minor',
      'difference_minor',
      'status',
    ].join(','),
  ];
  for (const [code, row] of Object.entries(report.byCurrency || {})) {
    lines.push(
      [
        report.date,
        code,
        row.orderGrossMinor,
        row.refundedMinor,
        row.disputedMinor,
        row.netMinor,
        row.gatewayNetMinor ?? '',
        row.differenceMinor ?? '',
        report.status,
      ]
        .map(csvCell)
        .join(',')
    );
  }
  lines.push('');
  lines.push('discrepancy_type,payment_intent_id,currency_code,local_minor,gateway_minor,message');
  for (const d of report.discrepancies || []) {
    lines.push(
      [d.type, d.paymentIntentId, d.currencyCode, d.localMinor, d.gatewayMinor, d.message]
        .map(csvCell)
        .join(',')
    );
  }
  return lines.join('\n');
}

module.exports = {
  DISPUTE_EVENT_TYPES,
  DISPUTE_LOSS_STATUSES,
  REFUND_IN_FLIGHT_STATUSES,
  isDisputeEventType,
  creditedCoinsForIntent,
  refundableAmount,
  inFlightRefunds,
  reserveRefund,
  releaseRefundReservation,
  applyRefund,
  retryRefund,
  refreshRefund,
  recordDispute,
  resolveDispute,
  handleDisputeEvent,
  financialSummary,
  dailyReconciliation,
  normalizeGatewayBill,
  toCsv,
  createReview,
};
