'use strict';

/**
 * 账户只读接口的通用读取策略（L14）。
 *
 * - 本人查询始终以认证主体为准：路由层不再采用请求传入的 userId。
 * - 分页参数限长：start ≥ 1，limit 收敛到 [1, maxLimit]。
 * - 日期窗口受限：仅接受 'All' 或 YYYY-MM-DD；两者都给具体日期时校验
 *   合法性与跨度（默认 ≤ 92 天），避免无界扫描。
 */

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_MAX_LIMIT = 100;
const DEFAULT_DATE_WINDOW_DAYS = 92;

function validId(v) {
  return /^[a-f\d]{24}$/i.test(String(v === undefined || v === null ? '' : v));
}

function parsePage(query = {}, { defaultLimit = 50, maxLimit = DEFAULT_MAX_LIMIT } = {}) {
  const cap = Math.max(1, Number(maxLimit) || DEFAULT_MAX_LIMIT);
  const fallback = Math.min(Math.max(1, Number(defaultLimit) || 50), cap);
  const startRaw = parseInt(query.start, 10);
  const limitRaw = parseInt(query.limit, 10);
  const start = Number.isFinite(startRaw) && startRaw > 0 ? startRaw : 1;
  const limit =
    Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, cap) : fallback;
  return { start, limit };
}

function isAll(value) {
  if (value === undefined || value === null) return true;
  const text = String(value).trim().toLowerCase();
  return text === '' || text === 'all';
}

function parseDateWindow({ startDate, endDate, maxDays = DEFAULT_DATE_WINDOW_DAYS } = {}) {
  const fromAll = isAll(startDate);
  const toAll = isAll(endDate);
  if (fromAll && toAll) {
    return { ok: true, startAt: null, endAt: null };
  }
  if (fromAll || toAll) {
    return { ok: false, error: 'startDate 与 endDate 必须同时提供或同时为 All' };
  }
  const from = String(startDate).trim();
  const to = String(endDate).trim();
  if (!DATE_PATTERN.test(from) || !DATE_PATTERN.test(to)) {
    return { ok: false, error: '日期格式须为 YYYY-MM-DD' };
  }
  const startAt = new Date(`${from}T00:00:00.000Z`);
  const endAt = new Date(`${to}T00:00:00.000Z`);
  if (Number.isNaN(startAt.getTime()) || Number.isNaN(endAt.getTime())) {
    return { ok: false, error: '日期无效' };
  }
  // 拒绝 2026-02-31 这类被 JS 静默滚动的日期
  if (startAt.toISOString().slice(0, 10) !== from || endAt.toISOString().slice(0, 10) !== to) {
    return { ok: false, error: '日期无效' };
  }
  if (endAt < startAt) {
    return { ok: false, error: 'endDate 不得早于 startDate' };
  }
  const spanDays = Math.round((endAt - startAt) / 86400000) + 1;
  const cap = Math.max(1, Number(maxDays) || DEFAULT_DATE_WINDOW_DAYS);
  if (spanDays > cap) {
    return { ok: false, error: `日期跨度不得超过 ${cap} 天` };
  }
  return { ok: true, startAt, endAt };
}

// parseDateWindow returns UTC midnight on both selected dates. Use a
// half-open interval to include the entire last day, even for a one-day range.
function dateRangeFilter({ startAt, endAt }) {
  return { $gte: startAt, $lt: new Date(endAt.getTime() + 86400000) };
}

module.exports = {
  dateRangeFilter,
  validId,
  parsePage,
  parseDateWindow,
  DEFAULT_MAX_LIMIT,
  DEFAULT_DATE_WINDOW_DAYS,
};
