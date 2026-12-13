'use strict';

/**
 * 可选能力开关（G4/G8）。
 *
 * subscriptions / additionalProviders / dubbing / socialLogin / rewardedAds /
 * nativeApps / additionalMarkets 默认全部关闭。后台开关只做“启用/停用”可视化，
 * 未获负责人批准前运行时一律按关闭处理；服务端判定必须以本模块的严格布尔口径
 * 为准，不允许 truthy 字符串或历史遗留配置把能力打开。
 */

const { FEATURE_FLAG_KEYS } = require('./setting-policy');

const DEFAULT_FEATURE_FLAGS = Object.freeze(
  FEATURE_FLAG_KEYS.reduce((acc, key) => {
    acc[key] = false;
    return acc;
  }, {})
);

function sourceOf(setting) {
  if (!setting) return {};
  if (typeof setting.toObject === 'function') {
    const object = setting.toObject();
    return object && typeof object.featureFlags === 'object' ? object.featureFlags : {};
  }
  return setting.featureFlags && typeof setting.featureFlags === 'object' ? setting.featureFlags : {};
}

/** 归一化为严格的布尔映射：未知键丢弃，非 true 一律 false。 */
function normalizeFeatureFlags(setting) {
  const source = sourceOf(setting);
  const flags = {};
  for (const key of FEATURE_FLAG_KEYS) {
    flags[key] = source[key] === true;
  }
  return flags;
}

/** 服务端门控：仅显式 true 视为启用；未知键、缺失文档一律 false。 */
function isFeatureEnabled(setting, key) {
  if (!FEATURE_FLAG_KEYS.includes(key)) return false;
  return sourceOf(setting)[key] === true;
}

/**
 * 后台/客户端展示模型：enabled + status。
 * status=pending_approval 表示该能力尚未启用（后台显示“未启用 / 待批准”）。
 */
function describeFeatureFlags(setting) {
  const flags = normalizeFeatureFlags(setting);
  const description = {};
  for (const key of FEATURE_FLAG_KEYS) {
    description[key] = {
      enabled: flags[key],
      status: flags[key] ? 'enabled' : 'pending_approval',
    };
  }
  return description;
}

module.exports = {
  DEFAULT_FEATURE_FLAGS,
  FEATURE_FLAG_KEYS,
  normalizeFeatureFlags,
  isFeatureEnabled,
  describeFeatureFlags,
};
