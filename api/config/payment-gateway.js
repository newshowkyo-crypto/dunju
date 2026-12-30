'use strict';

/**
 * L69 支付网关模式与密钥口径。
 *
 * - 生效模式：PAYMENT_GATEWAY_MODE（test|live）显式覆盖，否则 production→live，
 *   其余→test；
 * - 真实 Stripe 密钥只批准与模式匹配的前缀：test↔sk_test_、live↔sk_live_；
 * - sandbox/stub 隔离适配器仅在非生产可用，且优先于真实适配器（L16/L25）；
 * - 启动审计：live 模式下密钥前缀不匹配直接拒绝启动，缺失时由结算准入拒绝支付。
 */

const ALLOWED_MODES = new Set(['test', 'live']);

function normalizeMode(value) {
  return String(value == null ? '' : value).trim().toLowerCase();
}

/** 解析生效网关模式。 */
function resolveGatewayMode(env = process.env) {
  const explicit = normalizeMode(env.PAYMENT_GATEWAY_MODE);
  if (explicit) {
    if (!ALLOWED_MODES.has(explicit)) {
      throw new Error(`PAYMENT_GATEWAY_MODE 无效：${explicit}（只允许 test 或 live）`);
    }
    return { mode: explicit, source: 'env' };
  }
  const nodeEnv = String(env.NODE_ENV || 'development').trim();
  return { mode: nodeEnv === 'production' ? 'live' : 'test', source: 'node-env' };
}

/** 仅识别服务端密钥前缀（公钥/受限密钥不算真实适配器密钥）。 */
function stripeKeyPrefix(key) {
  const value = String(key || '').trim();
  if (/^sk_test_/.test(value)) return 'test';
  if (/^sk_live_/.test(value)) return 'live';
  return null;
}

function isStripeKeyApprovedForMode({ mode, key }) {
  const normalized = normalizeMode(mode) || resolveGatewayMode().mode;
  const prefix = stripeKeyPrefix(key);
  return !!prefix && prefix === normalized;
}

function isIsolatedAdapterActive(env = process.env) {
  if (String(env.NODE_ENV || '').trim() === 'production') return false;
  // 与结算、退款适配器一致，只有显式指定的小写值才会生效。
  return ['sandbox', 'stub'].includes(env.PAYMENT_ADAPTER);
}

/** 对外可审核的网关状态（不含任何密钥）。 */
function describePaymentGateway(env = process.env) {
  const { mode, source } = resolveGatewayMode(env);
  const key = String(env.STRIPE_SECRET_KEY || '').trim();
  const prefix = stripeKeyPrefix(key);
  const isolated = isIsolatedAdapterActive(env);
  return {
    mode,
    modeSource: source,
    keyPresent: !!key,
    keyPrefix: prefix,
    keyApproved: !!prefix && prefix === mode,
    isolatedAdapter: isolated ? env.PAYMENT_ADAPTER : null,
    ready: isolated || (!!prefix && prefix === mode),
  };
}

/**
 * 断言真实密钥已被当前模式批准；密钥缺失视为「未配置」，由结算准入拒绝支付。
 * live 模式下前缀不匹配直接抛错（fail closed）。
 */
function assertApprovedGateway({ env = process.env } = {}) {
  const desc = describePaymentGateway(env);
  if (desc.keyPresent && !desc.keyApproved && desc.mode === 'live') {
    throw new Error(
      `支付网关密钥未被批准：mode=${desc.mode} keyPrefix=${desc.keyPrefix}；禁止用测试密钥上生产`
    );
  }
  return desc;
}

/** 启动审计：输出可复核状态，live 模式不匹配时失败关闭。 */
function verifyPaymentGatewayAtBoot({ env = process.env, logger } = {}) {
  const log = logger || require('../lib/logger').logger;
  const desc = assertApprovedGateway({ env });
  if (desc.keyPresent && !desc.keyApproved) {
    log.warn('payment_gateway.key_mode_mismatch', '密钥前缀与生效模式不匹配，真实适配器不启用', {
      mode: desc.mode,
      keyPrefix: desc.keyPrefix,
      isolatedAdapter: desc.isolatedAdapter,
    });
  } else if (!desc.ready) {
    log.warn(
      'payment_gateway.unavailable',
      '未配置已批准的 Stripe 密钥，支付将保持不可用（失败关闭）',
      { mode: desc.mode, modeSource: desc.modeSource, keyPresent: desc.keyPresent }
    );
  } else {
    const message = desc.isolatedAdapter ? '隔离支付适配器已启用' : '支付网关模式与密钥校验通过';
    log.info('payment_gateway.ready', message, {
      mode: desc.mode,
      keyPrefix: desc.keyPrefix,
      isolatedAdapter: desc.isolatedAdapter,
    });
  }
  return desc;
}

module.exports = {
  ALLOWED_MODES,
  resolveGatewayMode,
  stripeKeyPrefix,
  isStripeKeyApprovedForMode,
  isIsolatedAdapterActive,
  describePaymentGateway,
  assertApprovedGateway,
  verifyPaymentGatewayAtBoot,
};
