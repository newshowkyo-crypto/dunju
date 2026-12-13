'use strict';

/**
 * P1 凭证启用策略：测试通过是必要条件，但不是唯一条件。
 * 对已知密钥前缀、私钥形态与占位值做失败关闭校验；本地回环仅用于授权探针，不放宽密钥前缀。
 */

const PLACEHOLDER_PATTERN =
  /^(example|changeme|change[-_]?me|secret|password|123456|test|todo|placeholder|your[_-].*|<.*>)$/i;

const PREFIX_POLICY = {
  'payment.stripeSecretKey': [/^sk_(test|live)_[A-Za-z0-9]+$/],
  'payment.stripePublishableKey': [/^pk_(test|live)_[A-Za-z0-9]+$/],
  'payment.razorpayKeyId': [/^rzp_(test|live)_[A-Za-z0-9]+$/],
  'payment.flutterwavePublicKey': [/^FLWPUBK-[A-Za-z0-9]+(-[A-Za-z0-9]+)?$/],
  'payment.flutterwaveSecretKey': [/^FLWSECK-[A-Za-z0-9]+(-[A-Za-z0-9]+)?$/],
  'notify.telegramBotToken': [/^\d{6,}:[A-Za-z0-9_-]{20,}$/],
};

function assertEnablePolicy({ provider, key, value, field }) {
  const identity = `${provider}.${key}`;
  const text = String(value == null ? '' : value).trim();
  const errors = [];
  if (!text) errors.push(`${identity} 不能为空`);
  if (PLACEHOLDER_PATTERN.test(text)) errors.push(`${identity} 不得为占位值`);

  const prefixes = PREFIX_POLICY[identity] || [];
  if (prefixes.length && !prefixes.some((pattern) => pattern.test(text))) {
    errors.push(`${identity} 密钥前缀或格式不符合该渠道要求`);
  }
  if (field?.tester === 'format' && field.pattern && !field.pattern.test(text)) {
    errors.push(`${identity} 未通过字段格式校验`);
  }
  if (identity === 'social.applePrivateKey' && !/BEGIN [A-Z ]*PRIVATE KEY/.test(text)) {
    errors.push('applePrivateKey 必须是 PEM 私钥内容');
  }
  // G4：批准字段必须显式为 true，禁止“yes/1/on”等模糊写法被误当批准。
  if (key === 's3Approved' || key === 'spacesApproved') {
    if (text !== 'true') errors.push(`${identity} 必须显式填写 true 才算批准启用`);
  }
  return { ok: errors.length === 0, errors };
}

module.exports = { assertEnablePolicy, PREFIX_POLICY, PLACEHOLDER_PATTERN };
