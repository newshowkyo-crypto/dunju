'use strict';

/**
 * L25 Stripe 支付适配与意图状态口径。
 *
 * - buildStripeAdapter：用服务端密钥构造适配器；创建/查询走 requestWithRetry，
 *   仅对连接错误与 408/409/429/5xx 重试，避免瞬时失败被放大。
 * - describePaymentIntent / decideFulfillment：把 Stripe PaymentIntent 状态
 *   收敛为客户端与订单共用的决策口径（成功才履约；3DS/处理中保持待支付；
 *   失败/取消写入终态）。
 */

const RETRYABLE_STATUS = new Set([408, 409, 429, 500, 502, 503, 504]);

function isRetryableStripeError(err) {
  if (!err || typeof err !== 'object') return false;
  if (err.type === 'StripeConnectionError' || err.type === 'StripeAPIConnectionError') return true;
  const status = Number(err.statusCode || err.status);
  return Number.isInteger(status) && RETRYABLE_STATUS.has(status);
}

async function requestWithRetry(fn, { retries = 2, baseDelayMs = 250 } = {}) {
  let attempt = 0;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      attempt += 1;
      if (attempt > retries || !isRetryableStripeError(err)) throw err;
      await new Promise((resolve) => setTimeout(resolve, baseDelayMs * 2 ** (attempt - 1)));
    }
  }
}

function buildStripeAdapter({ secretKey, maxRetries = 2 } = {}) {
  const key = String(secretKey || '').trim();
  if (!/^sk_(test|live)_/.test(key)) {
    throw new Error('Invalid Stripe secret key');
  }
  const stripe = require('stripe')(key);
  return {
    type: 'stripe',
    createPaymentIntent(params) {
      const options = params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : undefined;
      return requestWithRetry(() => stripe.paymentIntents.create(params.body, options), {
        retries: maxRetries,
      });
    },
    retrieve(paymentIntentId) {
      return requestWithRetry(() => stripe.paymentIntents.retrieve(paymentIntentId), {
        retries: maxRetries,
      });
    },
    createRefund(params) {
      const options = params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : undefined;
      return requestWithRetry(() => stripe.refunds.create(params.body, options), {
        retries: maxRetries,
      });
    },
    retrieveRefund(refundId) {
      return requestWithRetry(() => stripe.refunds.retrieve(refundId), {
        retries: maxRetries,
      });
    },
  };
}

/**
 * PaymentIntent → 统一状态。
 * state: succeeded | processing | requires_action | failed | canceled | pending
 */
function describePaymentIntent(intent) {
  const id = String(intent?.id || '');
  switch (intent?.status) {
    case 'succeeded':
      return { paymentIntentId: id, state: 'succeeded', fulfilled: true };
    case 'processing':
      return { paymentIntentId: id, state: 'processing', fulfilled: false };
    case 'requires_action':
      return {
        paymentIntentId: id,
        state: 'requires_action',
        fulfilled: false,
        requiresAction: true,
        clientSecret: String(intent.client_secret || ''),
      };
    case 'requires_payment_method':
      return {
        paymentIntentId: id,
        state: 'failed',
        fulfilled: false,
        message: intent.last_payment_error?.message || 'Payment failed',
      };
    case 'canceled':
      return { paymentIntentId: id, state: 'canceled', fulfilled: false, message: 'Payment canceled' };
    default:
      return { paymentIntentId: id, state: 'pending', fulfilled: false };
  }
}

/**
 * Stripe Refund → 统一退款状态。
 * state: succeeded | processing | failed | canceled
 */
function describeRefund(refund) {
  const id = String(refund?.id || '');
  const paymentIntentId = String(refund?.payment_intent || refund?.paymentIntentId || '');
  switch (String(refund?.status || '').toLowerCase()) {
    case 'succeeded':
      return { refundId: id, paymentIntentId, state: 'succeeded', fulfilled: true };
    case 'pending':
    case 'processing':
      return { refundId: id, paymentIntentId, state: 'processing', fulfilled: false };
    case 'requires_action':
      return { refundId: id, paymentIntentId, state: 'failed', fulfilled: false, message: 'Refund requires action' };
    case 'canceled':
      return { refundId: id, paymentIntentId, state: 'canceled', fulfilled: false, message: 'Refund canceled' };
    case 'failed':
      return {
        refundId: id,
        paymentIntentId,
        state: 'failed',
        fulfilled: false,
        message: refund?.failure_reason || refund?.last_payment_error?.message || 'Refund failed',
      };
    default:
      return { refundId: id, paymentIntentId, state: 'unknown', fulfilled: false };
  }
}

/**
 * 依据意图状态决定订单处理动作：fulfill / hold / mark-failed / mark-canceled。
 */
function decideFulfillment(described) {
  switch (described?.state) {
    case 'succeeded':
      return 'fulfill';
    case 'failed':
      return 'mark-failed';
    case 'canceled':
      return 'mark-canceled';
    default:
      return 'hold';
  }
}

module.exports = {
  buildStripeAdapter,
  describePaymentIntent,
  describeRefund,
  decideFulfillment,
  requestWithRetry,
  isRetryableStripeError,
};
