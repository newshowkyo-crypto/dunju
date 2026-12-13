'use strict';

/**
 * 公开设置响应模型（L10）。
 *
 * 客户端读取走显式允许列表：只有 PUBLIC_SETTING_PATHS 中的字段会出现在
 * retrieveSettingsForUser 的响应里。支付私钥、邮件/存储/翻译密钥、私有的
 * Google 服务账号 JSON 等只保留在服务端（后台管理接口经 adminAuth 使用）。
 */

const { normalizeLocale } = require('./localized');
const { PREFIX_POLICY } = require('./credential-policy');

function menuLocales(tags) {
  return Array.isArray(tags) ? [...new Set(tags.map(normalizeLocale).filter(Boolean))] : [];
}

function stripePublicKey(value) {
  const key = typeof value === 'string' ? value.trim() : '';
  return PREFIX_POLICY['payment.stripePublishableKey'].some((rule) => rule.test(key)) ? key : '';
}

const PUBLIC_SETTING_PATHS = [
  'currency',
  'storage',
  'android',
  'ios',
  'googlePlaySwitch',
  'stripeSwitch',
  'stripePublishableKey',
  'privacyPolicyLink',
  'termsOfUsePolicyLink',
  'durationOfShorts',
  'minCoinForCashOut',
  'minWithdrawalRequestedCoin',
  'referralRewardCoins',
  'referralRewardSwitch',
  'watchingVideoRewardCoins',
  'commentingRewardCoins',
  'likeVideoRewardCoins',
  'loginRewardCoins',
  'maxAdPerDay',
  'isGoogle',
  'freeEpisodesForNonVip',
  'contactEmail',
  'appStoreUrl',
  'googlePlayUrl',
  'termsUpdatedAt',
  'policyVersion',
  'baiduSubtitleSwitch',
  'subtitleSwitch',
  'subtitleTargetLanguages',
  // 品牌与页脚（H5 站头/页脚消费）
  'siteName',
  'siteLogo',
  'tgChannelUrl',
  'tgChannelTitle',
  'tgChannelSubtitle',
  'tgSupportUrl',
  'tgSupportTitle',
  'tgSupportSubtitle',
  'waSupportUrl',
  'waSupportTitle',
  'waSupportSubtitle',
  'footerDisclaimer',
  'footerCopyright',
  'enabledLocales',
  // G4/G8 可选能力：仅布尔开关本身可公开，用于前台按启用态显示/隐藏入口
  'featureFlags',
];

// 仅服务端可见：任何新增私密字段必须落入此清单并在测试中断言不公开。
const PRIVATE_SETTING_PATHS = [
  'stripeSecretKey',
  'razorPayId',
  'razorSecretKey',
  'flutterWaveId',
  'resendApiKey',
  'privateKey',
  'awsAccessKey',
  'awsBucketName',
  'awsEndpoint',
  'awsHostname',
  'awsRegion',
  'awsSecretKey',
  'doAccessKey',
  'doBucketName',
  'doEndpoint',
  'doHostname',
  'doRegion',
  'doSecretKey',
  'baiduApiKey',
  'baiduSecretKey',
  'baiduTranslateAppId',
  'baiduTranslateSecret',
  'aliyunTranslateAccessKeyId',
  'aliyunTranslateAccessKeySecret',
  'subtitleFfmpegPath',
];

function toPublicSetting(setting, env = process.env) {
  const source =
    setting && typeof setting.toObject === 'function' ? setting.toObject() : setting || {};
  const publicSetting = {};
  for (const key of PUBLIC_SETTING_PATHS) {
    if (source[key] !== undefined) publicSetting[key] = source[key];
  }
  // 后台覆盖值优先。历史误填或运行环境中的私钥绝不能作为公钥回传。
  if (source.stripePublishableKey !== undefined || env.STRIPE_PUBLISHABLE_KEY) {
    publicSetting.stripePublishableKey = stripePublicKey(
      source.stripePublishableKey || env.STRIPE_PUBLISHABLE_KEY
    );
  }
  if (source.enabledLocales !== undefined) publicSetting.enabledLocales = menuLocales(source.enabledLocales);
  return publicSetting;
}

module.exports = {
  menuLocales,
  stripePublicKey,
  PUBLIC_SETTING_PATHS,
  PRIVATE_SETTING_PATHS,
  toPublicSetting,
};
