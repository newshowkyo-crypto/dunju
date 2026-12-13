'use strict';

/**
 * L70 退款网关适配。
 *
 * - 生产只允许「密钥前缀与生效模式一致」的真实 Stripe 适配器；
 * - 非生产隔离测试可用 PAYMENT_ADAPTER=sandbox/stub，结果由环境显式注入；
 * - sandbox/stub 均按 idempotencyKey 返回同一笔退款，保证同键重试不重复出款。
 */

const crypto = require('crypto');
const { isStripeKeyApprovedForMode, resolveGatewayMode } = require('../../config/payment-gateway');
// G1：退款密钥读取运行时投影。
const { runtimeValue } = require('../../lib/runtime-credentials');
const { buildStripeAdapter, describeRefund } = require('./stripe');

const sandboxRefundStore = new Map();
// 一次性场景（failed_once / pending_once / canceled_once）：首调不缓存，允许同幂等键后续重试得到新结果。
const stubOnceSeen = new Set();

function isSandboxRefundActive() {
  return process.env.PAYMENT_ADAPTER === 'sandbox' && process.env.NODE_ENV !== 'production';
}

function isStubRefundActive() {
  return process.env.PAYMENT_ADAPTER === 'stub' && process.env.NODE_ENV !== 'production';
}

function stableRefundId(idempotencyKey) {
  return `re_sandbox_${crypto.createHash('sha1').update(String(idempotencyKey)).digest('hex').slice(0, 20)}`;
}

function findStoredRefund(refundId) {
  const id = String(refundId || '');
  for (const refund of sandboxRefundStore.values()) {
    if (refund && refund.id === id) return refund;
  }
  return null;
}

function stubRefund(scenario, { paymentIntentId, amount, currency }) {
  const base = {
    id: stableRefundId(`${scenario}:${paymentIntentId}:${amount}`),
    payment_intent: paymentIntentId,
    amount,
    currency,
  };
  switch (String(scenario || '').toLowerCase()) {
    case 'pending':
    case 'processing':
      return { ...base, status: 'pending' };
    case 'failed':
      return { ...base, status: 'failed', failure_reason: 'card_declined' };
    case 'canceled':
      return { ...base, status: 'canceled' };
    default:
      return { ...base, status: 'succeeded' };
  }
}

/**
 * 解析退款适配器；未配置时返回 null，由调用方失败关闭（本地台账不得自行代表实退）。
 */
function resolveRefundAdapter() {
  if (isSandboxRefundActive()) {
    return {
      type: 'sandbox',
      async createRefund({ paymentIntentId, amount, currency, idempotencyKey }) {
        const key = String(idempotencyKey || '');
        if (key && sandboxRefundStore.has(key)) return sandboxRefundStore.get(key);
        const refund = {
          id: stableRefundId(key || `${paymentIntentId}:${amount}:${Date.now()}`),
          payment_intent: paymentIntentId,
          amount,
          currency,
          status: 'succeeded',
        };
        if (key) sandboxRefundStore.set(key, refund);
        return refund;
      },
      retrieveRefund: async (refundId) => {
        const found = findStoredRefund(refundId);
        if (!found) throw new Error(`Refund not found: ${refundId}`);
        return found;
      },
    };
  }

  if (isStubRefundActive()) {
    const scenario = process.env.PAYMENT_STUB_REFUND_SCENARIO || 'succeeded';
    return {
      type: 'stub',
      createRefund: async ({ paymentIntentId, amount, currency, idempotencyKey }) => {
        const key = String(idempotencyKey || '');
        if (key && sandboxRefundStore.has(key)) return sandboxRefundStore.get(key);

        const once = /^(.+)_once$/.exec(String(scenario || '').toLowerCase());
        if (once) {
          const seenKey = `${once[1]}:${key}`;
          if (!stubOnceSeen.has(seenKey)) {
            stubOnceSeen.add(seenKey);
            // 失败/取消为网关侧结果，不写幂等缓存；下次同键可重新发起并得到新结果。
            return stubRefund(once[1], { paymentIntentId, amount, currency });
          }
          const recovered = stubRefund('succeeded', { paymentIntentId, amount, currency });
          if (key) sandboxRefundStore.set(key, recovered);
          return recovered;
        }

        const refund = stubRefund(scenario, { paymentIntentId, amount, currency });
        if (key) sandboxRefundStore.set(key, refund);
        return refund;
      },
      retrieveRefund: async (refundId) => {
        const found = findStoredRefund(refundId);
        if (!found) throw new Error(`Refund not found: ${refundId}`);
        // 模拟真实网关的异步状态推进：查询时按当前 stub 场景返回最新状态。
        const current = String(process.env.PAYMENT_STUB_REFUND_SCENARIO || 'succeeded').toLowerCase();
        if (current === 'failed') {
          return { ...found, status: 'failed', failure_reason: 'card_declined' };
        }
        if (current === 'canceled') return { ...found, status: 'canceled' };
        if (current === 'pending' || current === 'processing') return { ...found, status: 'pending' };
        return { ...found, status: 'succeeded' };
      },
    };
  }

  const secretKey = runtimeValue('payment', 'stripeSecretKey', 'STRIPE_SECRET_KEY').trim();
  if (!/^sk_(test|live)_/.test(secretKey)) return null;
  const { mode } = resolveGatewayMode();
  if (!isStripeKeyApprovedForMode({ mode, key: secretKey })) return null;
  return buildStripeAdapter({ secretKey });
}

module.exports = {
  isSandboxRefundActive,
  isStubRefundActive,
  stubRefund,
  resolveRefundAdapter,
  describeRefund,
};
