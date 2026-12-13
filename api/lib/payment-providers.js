'use strict';

/**
 * L30 支付渠道目录（唯一口径）。
 *
 * 把「配置项存在」与「可售卖」分开：只有同时具备结算闸门（checkout-policy）
 * 与订单/履约闭环的渠道才允许 purchasable=true，客户端只为这类渠道渲染购买入口。
 * 其余渠道按 available（可用）/ pending（待联调）/ off（关闭）呈现，并携带
 * 后端模式、运营市场与测试证据，供后台与消费者端同一份数据展示。
 */

const { describePaymentOptions } = require('./checkout-policy');

const { resolveGatewayMode } = require('../config/payment-gateway');
const { stripePublicKey } = require('./public-settings');

function describeWebCheckout(setting, serverEnabled, env = process.env) {
  const mode = resolveGatewayMode(env).mode;
  const override = setting?.stripePublishableKey;
  const raw = override || env.STRIPE_PUBLISHABLE_KEY;
  const key = stripePublicKey(raw);
  const source = override ? 'setting' : raw ? 'runtime' : 'none';
  const issue = !raw ? 'missing' : !key ? 'invalid' : !key.startsWith('pk_' + mode + '_') ? 'mismatch' : '';
  return { mode, source, issue, enabled: serverEnabled === true && !issue };
}

const CATALOG = [
  {
    id: 'stripe',
    name: 'Stripe',
    backendMode: 'integrated',
    configurable: true,
    orderLoop: true,
    evidence: ['V25 待支付订单+支付意图', 'V26 验签幂等履约', 'V27 退款/拒付对账'],
  },
  {
    id: 'razorpay',
    name: 'Razorpay',
    backendMode: 'config_only',
    configurable: true,
    orderLoop: false,
    evidence: ['后台配置写入回归（L15/L24）', '审计 A5：无适配器与订单闭环'],
  },
  {
    id: 'flutterwave',
    name: 'Flutterwave',
    backendMode: 'config_only',
    configurable: true,
    orderLoop: false,
    evidence: ['后台配置写入回归（L15/L24）', '审计 A5：无适配器与订单闭环'],
  },
  {
    id: 'googleplay',
    name: 'Google Play',
    backendMode: 'native_billing',
    configurable: true,
    orderLoop: false,
    evidence: ['审计 A5：应用内计费为独立交付，H5 无购买入口'],
  },
  {
    id: 'paypal',
    name: 'PayPal',
    backendMode: 'none',
    configurable: false,
    orderLoop: false,
    evidence: ['审计 A5：未发现可运行的支付闭环'],
  },
  {
    id: 'cashfree',
    name: 'Cashfree',
    backendMode: 'none',
    configurable: false,
    orderLoop: false,
    evidence: ['审计 A5：未发现可运行的支付闭环'],
  },
  {
    id: 'paystack',
    name: 'Paystack',
    backendMode: 'none',
    configurable: false,
    orderLoop: false,
    evidence: ['审计 A5：未发现可运行的支付闭环'],
  },
];

const PAYMENT_PROVIDER_IDS = CATALOG.map((row) => row.id);

function hasText(value) {
  return typeof value === 'string' ? value.trim().length > 0 : value != null;
}

function channelState(id, setting, stripeEnabled) {
  switch (id) {
    case 'stripe':
      return stripeEnabled ? 'available' : 'off';
    case 'razorpay':
      return setting?.razorPaySwitch === true || hasText(setting?.razorPayId) ? 'pending' : 'off';
    case 'flutterwave':
      return setting?.flutterWaveSwitch === true || hasText(setting?.flutterWaveId) ? 'pending' : 'off';
    case 'googleplay':
      return setting?.googlePlaySwitch === true ? 'pending' : 'off';
    default:
      return 'off';
  }
}

/**
 * 返回渠道状态行：{ id, name, state, backendMode, orderLoop, purchasable,
 *                   market:{countryCode,currencyCode}, evidence[] }
 * purchasable 仅限 state=available 且 orderLoop=true（当前仅 Stripe）。
 */
function describePaymentProviders(setting, { stripeEnabled } = {}) {
  const enabled = stripeEnabled === undefined
    ? describePaymentOptions(setting).stripe.enabled
    : Boolean(stripeEnabled);
  const countryCode = String(setting?.currency?.countryCode || '').trim();
  const currencyCode = String(setting?.currency?.currencyCode || '').trim();

  return CATALOG.map((row) => {
    const state = channelState(row.id, setting, enabled);
    return {
      id: row.id,
      name: row.name,
      state,
      backendMode: row.backendMode,
      orderLoop: row.orderLoop,
      purchasable: state === 'available' && row.orderLoop === true,
      market: { countryCode, currencyCode },
      evidence: row.evidence.slice(),
    };
  });
}

module.exports = {
  CATALOG,
  PAYMENT_PROVIDER_IDS,
  describePaymentProviders,
  describeWebCheckout,
};
