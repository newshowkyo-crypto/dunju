'use strict';

/**
 * L26 支付事件履约：只对验签通过、与订单报价一致的成功意图发放权益。
 *
 * - PaymentEvent(eventId 唯一) 领取事件，重复投递直接返回既有结果；
 *   failed 事件允许以同一 eventId 重试，处理状态可追踪。
 * - assertEventMatchesOrder：金额、币种、订单号、账户与商品类型必须一致。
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

const SUPPORTED_EVENTS = new Set(['payment_intent.succeeded', 'payment_intent.canceled']);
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
  // 旧订单可能未附带这两个字段，已附带的必须与下单记录一致。
  const { userId, productType } = intent.metadata || {};
  if (userId != null && String(userId) !== String(order.user)) {
    throw new Error('Order account mismatch');
  }
  if (productType != null && productType !== order.productType) {
    throw new Error('Order product type mismatch');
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
  if (order.status === 'success' || order.status === 'refunded') {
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
  if (!record) {
    try {
      record = await PaymentEvent.create({
        provider: 'stripe',
        eventId,
        type: event.type || '',
        status: 'pending',
        attempts: 1,
        paymentIntentId: String(intent?.id || ''),
        orderId: String(intent?.metadata?.orderId || ''),
        payload: event,
      });
      return { record, retry: true };
    } catch (err) {
      if (err?.code !== 11000 && err?.code !== 11001) throw err;
      record = await PaymentEvent.findOne({ eventId }).lean();
      if (!record) throw err;
    }
  }

  const stale = record.status === 'pending' && staleAfterMs > 0 &&
    Date.now() - new Date(record.updatedAt).getTime() >= staleAfterMs;
  if (record.status !== 'failed' && !stale) return { record, retry: false };

  // 同一失败事件可能同时重投。只有认领到本次尝试的请求才能继续履约。
  const claimed = await PaymentEvent.findOneAndUpdate(
    { _id: record._id, status: record.status, updatedAt: record.updatedAt },
    { $set: { status: 'pending', lastError: '', payload: event }, $inc: { attempts: 1 } },
    { returnDocument: 'after' }
  ).lean();
  if (claimed) return { record: claimed, retry: true };
  return { record: await PaymentEvent.findById(record._id).lean(), retry: false };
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

  // 恢复接管会递增 attempts，迟到的旧任务不能覆盖新一轮的处理结果。
  const attempt = { _id: record._id, attempts: record.attempts, status: record.status };
  async function finish(status, details) {
    const fields = { status, processedAt: new Date(), lastError: '' };
    if (details.orderId) fields.orderId = details.orderId;
    const write = await PaymentEvent.updateOne(attempt, { $set: fields });
    if (!write.matchedCount) return { duplicate: true, eventId: record.eventId };
    return { ...details, eventId: record.eventId };
  }

  try {
    if (DISPUTE_EVENTS.has(event?.type)) {
      const result = await handleDisputeEvent(event);
      return await finish('processed', { status: 'processed', dispute: true, result });
    }

    if (!SUPPORTED_EVENTS.has(event?.type)) {
      return await finish('ignored', { ignored: true, type: event?.type });
    }

    if (typeof intent.id !== 'string' || !intent.id.trim()) throw new Error('Payment intent id is missing');
    const order = await Order.findOne({ paymentIntentId: intent.id }).lean();
    // 查单可能耗时到另一任务已经接管。按本轮认领条件续期，过期任务不得再写订单或发放权益。
    const renewed = await PaymentEvent.updateOne(attempt, { $set: { updatedAt: new Date() } });
    if (!renewed.matchedCount) return { duplicate: true, eventId: record.eventId };
    if (!order) throw new Error(`Order not found for intent ${intent.id}`);
    assertEventMatchesOrder(event, order);
    if (event.type === 'payment_intent.canceled') {
      if (intent.status !== 'canceled') throw new Error('Canceled event status mismatch');
      await markOrderTerminal(order, 'canceled');
      return await finish('processed', { status: 'processed', orderId: String(order._id), result: { status: order.status } });
    }
    // 兼容旧的成功事件快照，但不能按与事件类型冲突的意图状态发放权益。
    if (intent.status != null && intent.status !== 'succeeded') throw new Error('Succeeded event status mismatch');
    const result = await fulfillOrder(order, intent);
    return await finish('processed', { status: 'processed', orderId: String(order._id), result });
  } catch (err) {
    await PaymentEvent.updateOne(
      attempt,
      { $set: { status: 'failed', lastError: String(err?.message || err) } }
    );
    throw err;
  }
}

/**
 * L70：认领超时事件。恢复本身也可能中断，因此 processing 同样需要超时检查。
 * 按扫描到的状态和时间原子认领，避免并发接管刚刚恢复的事件。
 */
async function recoverStalePaymentEvents({ olderThanMs = 60_000, limit = 20 } = {}) {
  const cutoff = new Date(Date.now() - Math.max(0, Number(olderThanMs) || 0));
  const rows = await PaymentEvent.find({
    status: { $in: ['pending', 'processing'] },
    updatedAt: { $lte: cutoff },
  })
    .sort({ updatedAt: 1 })
    .limit(Math.max(1, Math.min(200, Number(limit) || 20)))
    .lean();

  const results = [];
  for (const row of rows) {
    const claimed = await PaymentEvent.findOneAndUpdate(
      { _id: row._id, status: row.status, updatedAt: row.updatedAt },
      { $set: { status: 'processing', lastError: '' }, $inc: { attempts: 1 } },
      { returnDocument: 'after' }
    ).lean();
    if (!claimed) {
      results.push({ eventId: row.eventId, recovered: false, reason: 'already-claimed' });
      continue;
    }
    try {
      const result = await handlePaymentEvent(row.payload, { replayRecord: claimed });
      if (result.duplicate) {
        results.push({ eventId: row.eventId, recovered: false, reason: 'already-claimed' });
      } else {
        results.push({ eventId: row.eventId, recovered: true, result });
      }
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
