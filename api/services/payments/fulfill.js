'use strict';

/**
 * L26 支付事件履约：只对验签通过、与订单报价一致的成功意图发放权益。
 *
 * - PaymentEvent(eventId 唯一) 领取事件，重复投递直接返回既有结果；
 *   failed 事件允许以同一 eventId 重试，处理状态可追踪。
 * - assertEventMatchesOrder：金额、币种、订单号与账户必须一致。
 * - 金币走 L17 统一账本（bizKey=coin-purchase:<intentId>）；VIP 以
 *   PaymentHistory.uniqueId 做幂等，随后把订单置 success。
 */

const Order = require('../../models/Order');
const User = require('../../models/User');
const CoinPlan = require('../../models/CoinPlan');
const VipPlan = require('../../models/VipPlan');
const PaymentEvent = require('../../models/PaymentEvent');
const { creditCoinPurchase } = require('../ledger');
const { markOrderTerminal } = require('../order-service');
const { orderBenefitPlan } = require('../../lib/market-quote');
const { handleDisputeEvent } = require('./reconcile');
// L46：服务端成功转化归因（失败不阻断履约）
const attribution = require('../attribution');
const { logger } = require('../../lib/logger');
// G1：默认密钥读取运行时投影（凭证中心 active 值优先）。
const { runtimeValue } = require('../../lib/runtime-credentials');

const SUPPORTED_EVENTS = new Set(['payment_intent.succeeded']);
// L27：拒付事件转对账台账处理（登记 / 裁决），不再一律忽略
const DISPUTE_EVENTS = new Set([
  'charge.dispute.created',
  'charge.dispute.updated',
  'charge.dispute.closed',
]);

function constructWebhookEvent({
  body,
  signature,
  secret,
  secretKey = runtimeValue('payment', 'stripeSecretKey', 'STRIPE_SECRET_KEY'),
}) {
  const key = String(secretKey || '').trim();
  if (!key) throw new Error('Stripe secret key is not configured');
  if (!secret) throw new Error('Webhook secret is not configured');
  if (!signature) throw new Error('Missing Stripe-Signature header');
  const stripe = require('stripe')(key);
  return stripe.webhooks.constructEvent(body, signature, secret);
}

function assertEventMatchesOrder(event, order) {
  const intent = event?.data?.object || {};
  if (!order || !order.user) throw new Error('Order account is missing');
  if (Number(intent.amount) !== Number(order.amountMinor)) {
    throw new Error(`Amount mismatch: intent=${intent.amount} order=${order.amountMinor}`);
  }
  const currency = String(intent.currency || '').toLowerCase();
  if (currency !== String(order.currencyCode || '').toLowerCase()) {
    throw new Error(`Currency mismatch: intent=${currency} order=${order.currencyCode}`);
  }
  const metadataOrderId = intent.metadata?.orderId;
  if (metadataOrderId && String(metadataOrderId) !== String(order._id)) {
    throw new Error(`Order mismatch: intent=${metadataOrderId} order=${order._id}`);
  }
}

// L28：期限与叠加统一走 vip-policy（月末收敛、未到期续购顺延、同意图幂等）
const { grantVip: grantVipByPolicy } = require('../vip-policy');

async function grantVip({ userId, plan, paymentIntentId, order = null }) {
  return grantVipByPolicy({ userId, plan, paymentIntentId, order });
}

// L46：成功转化写入归因台账；归因失败只记日志，不影响已完成的履约。
async function noteOrderAttribution(order) {
  try {
    await attribution.attributeOrderSuccess(order);
  } catch (err) {
    logger.warn('attribution_failed', 'Order attribution failed', {
      orderId: String(order._id),
      error: err.message,
    });
  }
}

async function fulfillOrder(order, intent) {
  if (order.status === 'success') {
    const user = await User.findById(order.user).lean();
    return { duplicate: true, user };
  }

  // L69：有订单锁定权益时不再回读当前套餐；旧订单（无快照）保留兼容回读。
  const lockedPlan = orderBenefitPlan(order);

  if (order.productType === 'coin') {
    let plan = lockedPlan;
    if (!plan) {
      plan = await CoinPlan.findById(order.productId).lean();
      if (!plan) throw new Error(`Coin plan not found: ${order.productId}`);
    }
    const credited = await creditCoinPurchase({
      userId: order.user,
      plan,
      paymentIntentId: intent.id,
      order,
    });
    await markOrderTerminal(order, 'success');
    await noteOrderAttribution(order);
    return credited;
  }

  if (order.productType === 'vip') {
    let plan = lockedPlan;
    if (!plan) {
      plan = await VipPlan.findById(order.productId).lean();
      if (!plan) throw new Error(`VIP plan not found: ${order.productId}`);
    }
    const granted = await grantVip({ userId: order.user, plan, paymentIntentId: intent.id, order });
    await markOrderTerminal(order, 'success');
    await noteOrderAttribution(order);
    return granted;
  }

  throw new Error(`Unsupported product type: ${order.productType}`);
}

async function claimEvent(event, intent, { staleAfterMs = 0 } = {}) {
  const eventId = String(event?.id || '');
  if (!eventId) throw new Error('Event id is missing');

  let record = await PaymentEvent.findOne({ eventId }).lean();
  if (record) {
    if (record.status === 'pending') {
      // L70：新鲜 pending 视为他处在途，不重放；超过阈值的陈旧 pending 允许认领重试。
      const stamp = record.updatedAt ? new Date(record.updatedAt).getTime() : NaN;
      const stale =
        Number.isFinite(stamp) && staleAfterMs > 0 && Date.now() - stamp >= staleAfterMs;
      if (!stale) return { record, retry: false };
      await PaymentEvent.updateOne({ _id: record._id }, { $inc: { attempts: 1 } });
      return { record, retry: true };
    }
    if (record.status === 'processing') return { record, retry: false };
    if (record.status === 'processed' || record.status === 'ignored') {
      return { record, retry: false };
    }
    // failed → 允许原事件重试
    await PaymentEvent.updateOne({ _id: record._id }, { $inc: { attempts: 1 } });
    return { record, retry: true };
  }

  try {
    record = await PaymentEvent.create({
      provider: 'stripe',
      eventId,
      type: event.type || '',
      status: 'pending',
      paymentIntentId: String(intent?.id || ''),
      orderId: String(intent?.metadata?.orderId || ''),
      payload: event,
    });
    await PaymentEvent.updateOne({ _id: record._id }, { $inc: { attempts: 1 } });
    return { record, retry: true };
  } catch (err) {
    if (err && (err.code === 11000 || err.code === 11001)) {
      const existing = await PaymentEvent.findOne({ eventId }).lean();
      if (existing && existing.status === 'failed') {
        await PaymentEvent.updateOne({ _id: existing._id }, { $inc: { attempts: 1 } });
        return { record: existing, retry: true };
      }
      return { record: existing, retry: false };
    }
    throw err;
  }
}

async function handlePaymentEvent(event, { staleAfterMs = 0, replayRecord = null } = {}) {
  const intent = event?.data?.object || {};
  let record;
  let retry;
  if (replayRecord) {
    record = replayRecord;
    retry = true;
  } else {
    ({ record, retry } = await claimEvent(event, intent, { staleAfterMs }));
  }

  if (!retry) {
    return { duplicate: true, status: record.status, eventId: record.eventId };
  }

  try {
    if (DISPUTE_EVENTS.has(event?.type)) {
      const result = await handleDisputeEvent(event);
      await PaymentEvent.updateOne(
        { _id: record._id },
        { $set: { status: 'processed', processedAt: new Date(), lastError: '' } }
      );
      return { status: 'processed', dispute: true, result, eventId: record.eventId };
    }

    if (!SUPPORTED_EVENTS.has(event?.type)) {
      await PaymentEvent.updateOne(
        { _id: record._id },
        { $set: { status: 'ignored', processedAt: new Date(), lastError: '' } }
      );
      return { ignored: true, type: event?.type, eventId: record.eventId };
    }

    const order = await Order.findOne({ paymentIntentId: intent.id }).lean();
    if (!order) throw new Error(`Order not found for intent ${intent.id}`);
    assertEventMatchesOrder(event, order);
    const result = await fulfillOrder(order, intent);
    await PaymentEvent.updateOne(
      { _id: record._id },
      { $set: { status: 'processed', processedAt: new Date(), lastError: '', orderId: String(order._id) } }
    );
    return { status: 'processed', orderId: String(order._id), result, eventId: record.eventId };
  } catch (err) {
    await PaymentEvent.updateOne(
      { _id: record._id },
      { $set: { status: 'failed', lastError: String(err?.message || err) } }
    );
    throw err;
  }
}

/**
 * L70：中断恢复——认领超过阈值的陈旧 pending 支付事件并重放履约。
 * 先原子置 processing（并发恢复只会有一个成功），再由幂等履约保证一次发放。
 */
async function recoverStalePaymentEvents({ olderThanMs = 60_000, limit = 20 } = {}) {
  const cutoff = new Date(Date.now() - Math.max(0, Number(olderThanMs) || 0));
  const rows = await PaymentEvent.find({
    status: 'pending',
    updatedAt: { $lte: cutoff },
  })
    .sort({ updatedAt: 1 })
    .limit(Math.max(1, Math.min(200, Number(limit) || 20)))
    .lean();

  const results = [];
  for (const row of rows) {
    const claimed = await PaymentEvent.findOneAndUpdate(
      { _id: row._id, status: 'pending' },
      { $set: { status: 'processing', lastError: '' }, $inc: { attempts: 1 } },
      { returnDocument: 'after' }
    ).lean();
    if (!claimed) {
      results.push({ eventId: row.eventId, recovered: false, reason: 'already-claimed' });
      continue;
    }
    try {
      const result = await handlePaymentEvent(row.payload, { replayRecord: claimed });
      results.push({ eventId: row.eventId, recovered: true, result });
    } catch (err) {
      results.push({
        eventId: row.eventId,
        recovered: false,
        error: String(err?.message || err),
      });
    }
  }

  return {
    scanned: rows.length,
    recovered: results.filter((r) => r.recovered).length,
    results,
  };
}

module.exports = {
  constructWebhookEvent,
  assertEventMatchesOrder,
  fulfillOrder,
  handlePaymentEvent,
  recoverStalePaymentEvents,
  grantVip,
};
