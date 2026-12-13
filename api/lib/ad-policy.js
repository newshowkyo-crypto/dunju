'use strict';

/**
 * 广告奖励/解锁准入策略（L19）。
 *
 * 目标：没有可信广告平台证明时，默认关闭「看广告领金币」与「看广告解锁」，
 * 服务端不再接受任何客户端自证的观看结果；生产代码路径不存在模拟广告发奖。
 *
 * 开关由后台显式开启后才放行（未来接入平台验证时再叠加可信校验，L47）。
 */

const { CODES } = require('./client-errors');

function fail(status, message, code) {
  return { ok: false, status, message, code };
}

function assertAdRewardAllowed(setting) {
  if (!setting) return fail(400, 'Ads are not available', CODES.ADS_UNAVAILABLE);
  if (setting.adRewardSwitch !== true) return fail(400, 'Ads are disabled', CODES.ADS_DISABLED);
  return { ok: true };
}

function assertAdUnlockAllowed(setting) {
  if (!setting) return fail(400, 'Ads are not available', CODES.ADS_UNAVAILABLE);
  if (setting.adUnlockSwitch !== true) return fail(400, 'Ads are disabled', CODES.ADS_DISABLED);
  return { ok: true };
}

/**
 * 公开广告状态（仅布尔，供前台同步展示与交互）。
 */
function describeAdOptions(setting) {
  return {
    rewardEnabled: !!setting && setting.adRewardSwitch === true,
    unlockEnabled: !!setting && setting.adUnlockSwitch === true,
  };
}

module.exports = {
  assertAdRewardAllowed,
  assertAdUnlockAllowed,
  describeAdOptions,
};
