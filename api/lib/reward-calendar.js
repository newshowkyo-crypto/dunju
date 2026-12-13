'use strict';

/**
 * L18 奖励每日边界（时区一致）。
 *
 * 所有「今天/昨天」判定必须基于店铺配置时区（Setting.dailyRewardTimezone），
 * 否则同一时刻在不同时区会得到不同的签到/广告重置边界，重试与跨区用户结果不一致。
 * 非法时区一律回退 UTC，保证服务可用。
 */

const DEFAULT_TIMEZONE = 'UTC';
const PARTS_FORMATTER = {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
};

function resolveTimezone(timezone) {
  if (typeof timezone !== 'string' || !timezone.trim()) return DEFAULT_TIMEZONE;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    return timezone;
  } catch {
    return DEFAULT_TIMEZONE;
  }
}

function zonedParts(date, timezone) {
  const tz = resolveTimezone(timezone);
  const parts = new Intl.DateTimeFormat('en-CA', { ...PARTS_FORMATTER, timeZone: tz }).formatToParts(
    date instanceof Date ? date : new Date(date)
  );
  const get = (type) => parts.find((p) => p.type === type)?.value || '';
  return { year: Number(get('year')), month: Number(get('month')), day: Number(get('day')), tz };
}

/** 指定时区下的 YYYY-MM-DD（自然日边界）。 */
function dayKey(date = new Date(), timezone = DEFAULT_TIMEZONE) {
  const { year, month, day } = zonedParts(date, timezone);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

const keyToUtcNoonMs = (key) => {
  const year = Number(key.slice(0, 4));
  const month = Number(key.slice(5, 7));
  const day = Number(key.slice(8, 10));
  return Date.UTC(year, month - 1, day, 12);
};

const utcKeyOf = (ms) => {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};

/**
 * 指定时区下相对今日偏移 deltaDays 的日期键（正确处理 DST/月末）。
 * 注意：不能直接用 UTC 整日偏移再格式化，负/正时区偏移会把日历日推前/推后一天；
 * 这里用「目标日历日的正午 UTC」作为锚点并迭代校正，保证结果即该时区的自然日。
 */
function addDays(date = new Date(), timezone = DEFAULT_TIMEZONE, deltaDays = 0) {
  const { year, month, day, tz } = zonedParts(date, timezone);
  const desiredKey = utcKeyOf(Date.UTC(year, month - 1, day + deltaDays));
  let guess = new Date(keyToUtcNoonMs(desiredKey));
  for (let i = 0; i < 4; i += 1) {
    const current = dayKey(guess, tz);
    if (current === desiredKey) return current;
    guess = new Date(guess.getTime() + (keyToUtcNoonMs(desiredKey) - keyToUtcNoonMs(current)));
  }
  return desiredKey;
}

module.exports = { DEFAULT_TIMEZONE, resolveTimezone, dayKey, addDays, zonedParts };
