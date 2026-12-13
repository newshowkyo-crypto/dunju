'use strict';

/**
 * 结算准入策略（L16）。
 *
 * 目标：未配置收款或交易开关关闭时，订单在创建前即被拒绝；演示环境的模拟
 * 发货只允许由隔离测试显式注入的 PAYMENT_ADAPTER=sandbox 适配器触发，生产
 * 代码路径不再自动发放金币/VIP。
 *
 * assertCheckoutAllowed 统一校验：支付开关、套餐状态与价格、币种配置、
 * 请求地区/币种是否可售，并解析可用支付适配器（真实 Stripe 或沙箱）。
 *
 * L69：金额一律为整数最小单位，按 ISO 4217 小数位换算（JPY/VND 等零小数位
 * 不再乘 100）；可传入 market-quote 解析出的地区报价快照。真实 Stripe 密钥
 * 只对批准的网关模式启用（config/payment-gateway）。
 */

const CURRENCY_CODE_PATTERN = /^[A-Za-z]{3}$/;
const COUNTRY_CODE_PATTERN = /^[A-Za-z]{2,3}$/;

const { CODES } = require('./client-errors');
const { currencyScale, toMinorUnits } = require('./market-pricing');
const { isStripeKeyApprovedForMode, resolveGatewayMode } = require('../config/payment-gateway');
// G1：支付密钥读取运行时投影（凭证中心 active 值优先，环境注入兜底）。
const { runtimeValue } = require('./runtime-credentials');

function fail(status, message) {
  return { ok: false, status, message, code: CODES.CHECKOUT_NOT_ALLOWED };
}

function isSandboxAdapterActive() {
  return process.env.PAYMENT_ADAPTER === 'sandbox' && process.env.NODE_ENV !== 'production';
}

// L25：隔离测试可用 PAYMENT_ADAPTER=stub + PAYMENT_STUB_SCENARIO 覆盖
// requires_action / failed / canceled / processing，不触达真实网关。
function isStubAdapterActive() {
  return process.env.PAYMENT_ADAPTER === 'stub' && process.env.NODE_ENV !== 'production';
}

// L69：未显式提供地区报价时，按站点币种把主单位换算成最小单位（兼容旧链路）。
function buildSiteQuote(setting, plan) {
  const code = String(setting?.currency?.currencyCode || '').trim().toUpperCase();
  if (!code || currencyScale(code) == null) {
    return { ok: false, message: 'Currency is not configured' };
  }
  const list = Number(plan?.price) || 0;
  const effective = Number(plan?.offerPrice) > 0 ? Number(plan.offerPrice) : list;
  return {
    ok: true,
    source: 'site',
    currencyCode: code,
    listAmountMinor: toMinorUnits(code, list),
    offerAmountMinor: toMinorUnits(code, effective),
    chargeAmountMinor: toMinorUnits(code, effective),
    priceVersion: 1,
  };
}

function stubIntent(scenario, { amount, currency }) {
  const id = `pi_stub_${scenario}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const base = { id, amount, currency };
  switch (scenario) {
    case 'requires_action':
      return { ...base, status: 'requires_action', client_secret: `pi_stub_secret_${id}` };
    case 'processing':
      return { ...base, status: 'processing' };
    case 'canceled':
      return { ...base, status: 'canceled' };
    case 'failed':
      return {
        ...base,
        status: 'requires_payment_method',
        last_payment_error: { message: 'Your card was declined.' },
      };
    default:
      return { ...base, status: 'succeeded' };
  }
}

/**
 * 解析支付适配器。
 * - 隔离测试可设置 PAYMENT_ADAPTER=sandbox/stub（非生产）注入受控结果；
 * - 其余情况必须存在服务端密钥系统注入的 STRIPE_SECRET_KEY（sk_ 前缀），
 *   由 api/services/payments/stripe 构造带重试与幂等键的真实适配器。
 * Setting 里保存的 stripeSecretKey 不再作为交易凭据（审计 P0：生产密钥只从
 * 密钥系统读取），仅后台展示与迁移用途。
 */
function resolvePaymentAdapter() {
  if (isSandboxAdapterActive()) {
    return {
      type: 'sandbox',
      createPaymentIntent: async ({ amount, currency }) => ({
        id: `pi_sandbox_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        amount,
        currency,
        status: 'succeeded',
      }),
    };
  }
  if (isStubAdapterActive()) {
    const scenario = String(process.env.PAYMENT_STUB_SCENARIO || 'succeeded');
    return {
      type: 'stub',
      createPaymentIntent: async ({ amount, currency }) => stubIntent(scenario, { amount, currency }),
    };
  }
  const secretKey = runtimeValue('payment', 'stripeSecretKey', 'STRIPE_SECRET_KEY').trim();
  if (!/^sk_(test|live)_/.test(secretKey)) return null;
  // L69：只有密钥前缀与生效网关模式一致才构造真实适配器（失败关闭）。
  const { mode } = resolveGatewayMode();
  if (!isStripeKeyApprovedForMode({ mode, key: secretKey })) return null;
  return require('../services/payments/stripe').buildStripeAdapter({ secretKey });
}

function planPrice(plan) {
  const raw = Number(plan?.offerPrice > 0 ? plan.offerPrice : plan?.price);
  return Number.isFinite(raw) ? raw : NaN;
}

/**
 * 校验是否允许为该套餐创建支付。
 * @param {{setting?: object, plan?: object, kind?: 'coin'|'vip', currency?: string, quote?: object}} params
 * @returns {{ok:true, adapter:object, amount:number, currency:string, quote:object}|{ok:false, status:number, message:string}}
 */
function assertCheckoutAllowed({ setting, plan, kind = 'coin', currency, quote = null } = {}) {
  if (!setting) return fail(400, 'Payment is not available');
  if (setting.stripeSwitch !== true) return fail(400, 'Payment is disabled');

  // 显式地区报价存在时，币种以市场报价为准；否则沿用站点币种配置校验。
  let siteQuote = null;
  if (!quote) {
    const currencyCode = String(setting.currency?.currencyCode || '').trim();
    if (!CURRENCY_CODE_PATTERN.test(currencyCode)) return fail(400, 'Currency is not configured');
    if (!COUNTRY_CODE_PATTERN.test(String(setting.currency?.countryCode || '').trim())) {
      return fail(400, 'Currency is not configured');
    }
    siteQuote = buildSiteQuote(setting, plan);
    if (!siteQuote.ok) return fail(400, siteQuote.message);
  }

  if (!plan) return fail(404, 'Plan not found');
  if (plan.isActive === false) return fail(400, 'Plan not available');

  const price = planPrice(plan);
  if (!Number.isFinite(price) || price < 0) return fail(400, 'Invalid plan configuration');
  if (kind === 'coin' && !(Number(plan.coin) > 0)) return fail(400, 'Invalid plan configuration');
  if (kind === 'vip' && !(Number(plan.validity) > 0)) return fail(400, 'Invalid plan configuration');

  const resolvedQuote = quote || siteQuote;
  // 地区/币种不可售：客户端声明的结算币种必须与解析出的报价币种一致
  const requested = String(currency || '').trim().toLowerCase();
  if (requested && requested !== String(resolvedQuote.currencyCode).toLowerCase()) {
    return fail(400, 'Not available in your region');
  }

  const adapter = resolvePaymentAdapter();
  if (!adapter) return fail(400, 'Payment is not configured');

  return {
    ok: true,
    adapter,
    amount: resolvedQuote.chargeAmountMinor,
    amountMinor: resolvedQuote.listAmountMinor,
    offerAmountMinor: resolvedQuote.offerAmountMinor,
    currency: String(resolvedQuote.currencyCode).toLowerCase(),
    quote: { ...resolvedQuote, source: resolvedQuote.source || (quote ? 'market' : 'site') },
  };
}

/**
 * 公开可售状态（不下发任何密钥）：支付开关开启且存在可用支付配置时为 true。
 */
function describePaymentOptions(setting) {
  const switchOn = !!setting && setting.stripeSwitch === true;
  const approvedKey = isStripeKeyApprovedForMode({
    key: runtimeValue('payment', 'stripeSecretKey', 'STRIPE_SECRET_KEY').trim(),
  });
  const enabled = switchOn && (approvedKey || isSandboxAdapterActive() || isStubAdapterActive());
  return { stripe: { enabled } };
}

module.exports = {
  assertCheckoutAllowed,
  describePaymentOptions,
  isSandboxAdapterActive,
};
