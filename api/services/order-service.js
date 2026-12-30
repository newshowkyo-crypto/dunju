'use strict';

/**
 * L25 订单服务：在支付意图创建前写入待支付订单，并把意图与订单关联。
 *
 * - createPendingOrder：按结算准入给出的报价（最小单位）落库，状态 pending；
 *   绝不先发货。legacy 保留套餐原始数值便于对账回溯。
 * - attachPaymentIntent / markOrderTerminal：把 PaymentIntent 结果写回订单。
 * - describeOrderPayment：供客户端独立查询的支付状态快照。
 */

const crypto = require('crypto');
const Order = require('../models/Order');
const { formatDate } = require('../utils/coin');
const { isKnownCurrency } = require('../lib/market-pricing');

function newOrderId() {
  return `ord_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
}

async function createPendingOrder({
  orderId,
  userId,
  productType,
  productId,
  currencyCode,
  amountMinor,
  offerAmountMinor,
  price = 0,
  offerPrice = 0,
  gateway = 'stripe',
  marketId = null,
  offerPriceId = null,
  priceVersion = 1,
  benefits = null,
}) {
  const code = String(currencyCode || 'UNKNOWN').toUpperCase();
  const order = await Order.create({
    ...(orderId ? { _id: orderId } : {}),
    user: userId,
    market: marketId || null,
    productType,
    productId: String(productId || ''),
    currencyCode: code,
    amountMinor: Math.max(0, Math.round(Number(amountMinor) || 0)),
    offerAmountMinor: Math.max(0, Math.round(Number(offerAmountMinor) || 0)),
    priceVersion: Math.max(1, Math.round(Number(priceVersion) || 1)),
    offerPriceId: offerPriceId || null,
    benefits: benefits || null,
    paymentGateway: gateway,
    status: 'pending',
    uniqueId: newOrderId(),
    date: formatDate(),
    currencyProven: isKnownCurrency(code),
    provenance: {
      currencyProven: isKnownCurrency(code),
      source: 'checkout',
      migratedAt: null,
    },
    legacy: {
      price: Number(price) || 0,
      offerPrice: Number(offerPrice) || 0,
      currencyCode: code,
      raw: null,
    },
  });
  return order;
}

// 客户端重试同一笔购买时，使用 MongoDB 自带的 _id 唯一约束原子占位。
// 仅接受随机请求号，按登录用户隔离，旧客户端仍走默认 ObjectId。
function checkoutOrderId(userId, attempt) {
  if (typeof attempt !== 'string' || !/^[0-9a-f]{32}$/.test(attempt)) return null;
  return crypto.createHash('sha256').update(`checkout:${userId}:${attempt}`).digest('hex').slice(0, 24);
}

async function reserveCheckout(details, attempt) {
  if (attempt === undefined) return { order: await createPendingOrder(details) };
  const orderId = checkoutOrderId(details.userId, attempt);
  if (!orderId) return { invalid: true };
  try {
    return { order: await createPendingOrder({ ...details, orderId }) };
  } catch (err) {
    if (err.code !== 11000) throw err;
    const existing = await Order.findOne({ _id: orderId, user: details.userId }).lean();
    if (!existing) throw err;
    if (existing.productType !== details.productType || existing.productId !== details.productId ||
        existing.currencyCode !== details.currencyCode.toUpperCase() || existing.amountMinor !== details.amountMinor) {
      return { invalid: true };
    }
    const payment = describeOrderPayment(existing);
    return { replay: { orderId, payment_state: payment.state } };
  }
}

async function attachPaymentIntent(order, { paymentIntentId }) {
  if (!order || !paymentIntentId) return order;
  await Order.updateOne({ _id: order._id }, { $set: { paymentIntentId: String(paymentIntentId) } });
  order.paymentIntentId = String(paymentIntentId);
  return order;
}

async function markOrderTerminal(order, status) {
  if (!order) return null;
  const set = { status };
  // 同步返回与回调可能持有不同快照，按库内状态保护成交时间和退款结果。
  if (status === 'success') set.succeededAt = { $ifNull: ['$succeededAt', '$$NOW'] };
  const filter = status === 'canceled'
    ? { _id: order._id, paymentIntentId: order.paymentIntentId, status: { $in: ['pending', 'processing'] } }
    : { _id: order._id, status: { $nin: ['success', 'refunded'] } };
  const updated = await Order.findOneAndUpdate(
    filter,
    [{ $set: set }],
    { returnDocument: 'after', updatePipeline: true }
  ).select('status succeededAt').lean();
  const current = updated || await Order.findById(order._id).select('status succeededAt').lean();
  if (!current) throw new Error(`Order not found: ${order._id}`);
  order.status = current.status;
  order.succeededAt = current.succeededAt;
  return order;
}

const INTENT_TO_ORDER_STATUS = {
  succeeded: 'success',
  failed: 'failed',
  canceled: 'canceled',
  processing: 'processing',
};

function resolveOrderStatus(intentState) {
  return INTENT_TO_ORDER_STATUS[intentState] || 'pending';
}

const ORDER_TO_PAYMENT_STATE = {
  success: 'succeeded',
  failed: 'failed',
  canceled: 'canceled',
  processing: 'processing',
  refunded: 'refunded',
};

function describeOrderPayment(order) {
  if (!order) return null;
  return {
    orderId: String(order._id),
    paymentIntentId: String(order.paymentIntentId || ''),
    productType: order.productType,
    status: order.status,
    state: ORDER_TO_PAYMENT_STATE[order.status] || 'pending',
    currencyCode: order.currencyCode,
    amountMinor: order.amountMinor,
    offerAmountMinor: order.offerAmountMinor,
  };
}

module.exports = {
  reserveCheckout,
  checkoutOrderId,
  createPendingOrder,
  attachPaymentIntent,
  markOrderTerminal,
  resolveOrderStatus,
  describeOrderPayment,
};
