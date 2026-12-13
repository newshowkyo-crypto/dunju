'use strict';

/**
 * 关键路径日期时间显示唯一口径（L35）。
 *
 * - 一律经 Intl.DateTimeFormat 按当前语言（BCP47）渲染，不接受裸 Date/toLocaleString；
 * - 时区显式传入（默认 UTC），避免服务器本地时区把结算/钱包记录显示成另一天；
 * - 非法值统一返回占位符，不抛错。
 */

const { normalizeLocale } = require('./locale');

function resolveTimeZone(timeZone) {
  if (!timeZone) return undefined;
  try {
    Intl.DateTimeFormat(undefined, { timeZone }).format(new Date());
    return timeZone;
  } catch (e) {
    return undefined;
  }
}

function formatDateTime(value, { lang, timeZone } = {}) {
  if (value == null || value === '') return '—';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const tag = normalizeLocale(lang) || 'en-US';
  const zone = resolveTimeZone(timeZone);
  try {
    return date.toLocaleString(tag, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      ...(zone ? { timeZone: zone } : {}),
    });
  } catch (e) {
    return '—';
  }
}

module.exports = { formatDateTime };
