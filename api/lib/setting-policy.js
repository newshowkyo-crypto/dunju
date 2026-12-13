'use strict';

/**
 * 后台设置写入白名单（L15）。
 *
 * updateSetting / handleSwitch / handleStorageSwitch 原本直接把请求字段
 * 合并进 Setting 文档，任何字段（含内部字段）都可被改写。这里以显式白名单
 * 限制可写字段，并对数值、布尔、字符串、数组做稳定校验；非法输入统一 4xx。
 */

const { normalizeLocale } = require('./localized');
const { stripePublicKey } = require('./public-settings');

const SETTING_EDITABLE_FIELDS = new Set([
  // 通用
  'settingId',
  'freeEpisodesForNonVip',
  'durationOfShorts',
  'privateKey',
  'privacyPolicyLink',
  'termsOfUsePolicyLink',
  'contactEmail',
  'appStoreUrl',
  'googlePlayUrl',
  'resendApiKey',
  'storage',
  'currency',
  // 存储/翻译/字幕
  'doEndpoint',
  'doAccessKey',
  'doSecretKey',
  'doHostname',
  'doBucketName',
  'doRegion',
  'awsEndpoint',
  'awsAccessKey',
  'awsSecretKey',
  'awsHostname',
  'awsBucketName',
  'awsRegion',
  'subtitleSwitch',
  'baiduSubtitleSwitch',
  'baiduApiKey',
  'baiduSecretKey',
  'baiduTranslateAppId',
  'baiduTranslateSecret',
  'aliyunTranslateAccessKeyId',
  'aliyunTranslateAccessKeySecret',
  'subtitleTargetLanguages',
  'subtitleFfmpegPath',
  // 支付
  'stripePublishableKey',
  'stripeSecretKey',
  'razorPayId',
  'razorSecretKey',
  'flutterWaveId',
  // 奖励
  'adRewardSwitch',
  'adUnlockSwitch',
  'maxAdPerDay',
  'loginRewardCoins',
  'loginRewardSwitch',
  'referralRewardCoins',
  'referralRewardSwitch',
  'dailyRewardTimezone',
  'watchingVideoRewardCoins',
  'commentingRewardCoins',
  'likeVideoRewardCoins',
  'minCoinForCashOut',
  'minWithdrawalRequestedCoin',
  // 品牌与页脚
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
  // 广告位 ID
  'android',
  'ios',
  // G4/G8 可选能力开关（后台可视化）
  'featureFlags',
]);

// G4/G8 可选能力：默认关闭，只接受显式布尔值；未列出的键一律拒绝。
const FEATURE_FLAG_KEYS = [
  'subscriptions',
  'additionalProviders',
  'dubbing',
  'socialLogin',
  'rewardedAds',
  'nativeApps',
  'additionalMarkets',
];

// handleSwitch 仅允许切换这些布尔开关
const SETTING_BOOLEAN_SWITCHES = new Set([
  'googlePlaySwitch',
  'stripeSwitch',
  'razorPaySwitch',
  'flutterWaveSwitch',
  'isGoogle',
  'subtitleSwitch',
  'baiduSubtitleSwitch',
  'loginRewardSwitch',
  'referralRewardSwitch',
  'adRewardSwitch',
  'adUnlockSwitch',
  ...FEATURE_FLAG_KEYS.map((key) => `featureFlags.${key}`),
]);

const STORAGE_TYPES = new Set(['local', 'awsS3', 'digitalOcean']);

const NUMBER_RULES = {
  freeEpisodesForNonVip: [0, 100000],
  durationOfShorts: [1, 86400],
  maxAdPerDay: [1, 100],
  loginRewardCoins: [0, 10000000],
  referralRewardCoins: [0, 10000000],
  watchingVideoRewardCoins: [0, 10000000],
  commentingRewardCoins: [0, 10000000],
  likeVideoRewardCoins: [0, 10000000],
  minCoinForCashOut: [0, 10000000],
  minWithdrawalRequestedCoin: [0, 10000000],
};

const BOOLEAN_FIELDS = new Set([
  'googlePlaySwitch',
  'stripeSwitch',
  'razorPaySwitch',
  'flutterWaveSwitch',
  'isGoogle',
  'subtitleSwitch',
  'baiduSubtitleSwitch',
  'loginRewardSwitch',
  'referralRewardSwitch',
  'adRewardSwitch',
  'adUnlockSwitch',
]);

const STRING_MAX_LENGTH = 4000;
const ARRAY_MAX_ITEMS = 32;

function reject(message) {
  return { ok: false, message };
}

const STORE_HOSTS = { appStoreUrl: 'apps.apple.com', googlePlayUrl: 'play.google.com' };

function validateValue(field, value) {
  if (field === 'stripePublishableKey') {
    if (typeof value !== 'string' || value.length > STRING_MAX_LENGTH || (value.trim() && !stripePublicKey(value))) {
      return reject('Stripe publishable key invalid');
    }
    return { ok: true, value: value.trim() };
  }
  if (Object.hasOwn(STORE_HOSTS, field) || ['tgChannelUrl', 'tgSupportUrl', 'waSupportUrl'].includes(field)) {
    if (value === '') return { ok: true, value };
    if (typeof value !== 'string' || value.length > 2000) return reject(field + ' URL invalid');
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password ||
        (STORE_HOSTS[field] && (url.host !== STORE_HOSTS[field] || url.pathname === '/'))) {
        return reject(field + ' HTTPS URL invalid');
      }
    } catch {
      return reject(field + ' URL invalid');
    }
    return { ok: true, value: value.trim() };
  }
  if (NUMBER_RULES[field]) {
    const n = Number(value);
    if (!Number.isFinite(n)) return reject(`${field} 必须为数字`);
    const [min, max] = NUMBER_RULES[field];
    if (n < min || n > max) return reject(`${field} 超出允许范围 [${min}, ${max}]`);
    return { ok: true, value: n };
  }
  if (BOOLEAN_FIELDS.has(field)) {
    if (typeof value !== 'boolean') return reject(`${field} 必须为布尔值`);
    return { ok: true, value };
  }
  if (field === 'dailyRewardTimezone') {
    if (typeof value !== 'string' || value.length === 0 || value.length > 64) {
      return reject('dailyRewardTimezone 必须为不超过 64 字符的时区名');
    }
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: value });
    } catch {
      return reject('dailyRewardTimezone 不是合法 IANA 时区');
    }
    return { ok: true, value };
  }
  if (field === 'subtitleTargetLanguages' || field === 'enabledLocales') {
    if (!Array.isArray(value) || value.length > ARRAY_MAX_ITEMS) {
      return reject(`${field} 必须为不超过 ${ARRAY_MAX_ITEMS} 项的数组`);
    }
    if (!value.every((item) => typeof item === 'string' && item.length <= 16)) {
      return reject(`${field} 含非法条目`);
    }
    if (field === 'enabledLocales') {
      const tags = value.map(normalizeLocale);
      if (tags.includes(null)) return reject('Unsupported menu language');
      return { ok: true, value: [...new Set(tags)] };
    }
    return { ok: true, value };
  }
  if (field === 'storage') {
    const local = value?.local;
    const awsS3 = value?.awsS3;
    const digitalOcean = value?.digitalOcean;
    if (
      typeof local !== 'boolean' ||
      typeof awsS3 !== 'boolean' ||
      typeof digitalOcean !== 'boolean'
    ) {
      return reject('storage.local/awsS3/digitalOcean 必须为布尔值');
    }
    return { ok: true, value: { local, awsS3, digitalOcean } };
  }
  if (field === 'currency') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return reject('currency 必须为对象');
    }
    for (const key of ['name', 'symbol', 'countryCode', 'currencyCode']) {
      if (typeof value[key] !== 'string' || value[key].length > 64) {
        return reject(`currency.${key} 必须为不超过 64 字符的字符串`);
      }
    }
    if (typeof value.isDefault !== 'boolean') {
      return reject('currency.isDefault 必须为布尔值');
    }
    return { ok: true, value };
  }
  if (field === 'featureFlags') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return reject('featureFlags 必须为对象');
    const clean = {};
    for (const key of Object.keys(value)) {
      if (!FEATURE_FLAG_KEYS.includes(key)) return reject(`未知可选能力开关：${key}`);
      if (typeof value[key] !== 'boolean') return reject(`featureFlags.${key} 必须为布尔值`);
      clean[key] = value[key];
    }
    if (Object.keys(clean).length === 0) return reject('featureFlags 至少包含一个已知开关');
    return { ok: true, value: clean };
  }
  if (field === 'android' || field === 'ios') {
    const google = value?.google || {};
    const clean = {};
    for (const key of ['interstitial', 'native', 'reward']) {
      const item = google[key] === undefined || google[key] === null ? '' : google[key];
      if (typeof item !== 'string' || item.length > 200) {
        return reject(`${field}.google.${key} 必须为不超过 200 字符的字符串`);
      }
      clean[key] = item;
    }
    return { ok: true, value: { google: clean } };
  }
  if (value === undefined || value === null) {
    return reject(`${field} 不能为空`);
  }
  if (typeof value === 'string') {
    if (value.length > STRING_MAX_LENGTH) return reject(`${field} 超长`);
    return { ok: true, value };
  }
  if (typeof value === 'object' && !Array.isArray(value)) {
    // privateKey 等 Mixed 字段：仅接受可序列化标量/对象，且限制体积
    const text = JSON.stringify(value);
    if (text === undefined || text.length > STRING_MAX_LENGTH) {
      return reject(`${field} 超长或不可序列化`);
    }
    return { ok: true, value };
  }
  return reject(`${field} 类型非法`);
}

/**
 * 过滤并校验更新体。返回 { ok, update } 或 { ok:false, message }。
 * body 中不允许出现白名单外的字段（settingId 除外，它只是定位符）。
 */
function pickSettingUpdate(body = {}) {
  const raw = body && typeof body === 'object' ? { ...body } : {};
  // 兼容旧后台表单的扁平字段名（原版直接合并时被 mongoose strict 丢弃，
  // 这里映射回 schema 的 android.google/ios.google，恢复真正的存取闭环）。
  for (const [legacyPrefix, platform] of [
    ['androidGoogle', 'android'],
    ['iosGoogle', 'ios'],
  ]) {
    const rewardKey = `${legacyPrefix}Reward`;
    const nativeKey = `${legacyPrefix}Native`;
    if (rewardKey in raw || nativeKey in raw) {
      const existing = raw[platform] && typeof raw[platform] === 'object' ? { ...raw[platform] } : {};
      const google = existing.google && typeof existing.google === 'object' ? { ...existing.google } : {};
      if (rewardKey in raw) google.reward = raw[rewardKey];
      if (nativeKey in raw) google.native = raw[nativeKey];
      existing.google = google;
      raw[platform] = existing;
      delete raw[rewardKey];
      delete raw[nativeKey];
    }
  }
  const source = raw;
  const keys = Object.keys(source);
  const illegal = keys.filter((k) => !SETTING_EDITABLE_FIELDS.has(k));
  if (illegal.length) {
    return reject(`不允许的字段：${illegal.join(',')}`);
  }
  const update = {};
  for (const key of keys) {
    if (key === 'settingId') continue;
    const result = validateValue(key, source[key]);
    if (!result.ok) return result;
    update[key] = result.value;
  }
  if (Object.keys(update).length === 0) {
    return reject('没有可更新的字段');
  }
  return { ok: true, update };
}

module.exports = {
  SETTING_EDITABLE_FIELDS,
  SETTING_BOOLEAN_SWITCHES,
  FEATURE_FLAG_KEYS,
  STORAGE_TYPES,
  NUMBER_RULES,
  pickSettingUpdate,
};
