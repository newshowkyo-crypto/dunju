'use strict';

// L80 找回密码节流：按桶原子自增并返回是否放行。
// 窗口内超过 limit 的请求被拒绝（调用方仍须返回同一中性反馈且不投递）。
// L92：改用单条聚合管道更新实现「新桶创建 / 过期桶重建」的原子语义，
// 并发请求严格按实际次数计数，不再出现双写或重复键中断。
const RateLimitEntry = require('../models/RateLimitEntry');

function defaultLimit() {
  const parsed = Number(process.env.FORGOT_RATE_LIMIT_MAX);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 5;
}

function defaultWindowMs() {
  const parsed = Number(process.env.FORGOT_RATE_LIMIT_WINDOW_MS);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 15 * 60 * 1000;
}

/**
 * @param {{key:string, limit?:number, windowMs?:number}} input
 * @returns {Promise<{allowed:boolean, count:number, limit:number, retryAfterSeconds:number}>}
 */
async function rateLimitHit({ key, limit, windowMs }) {
  const max = Number(limit ?? defaultLimit());
  const window = Number(windowMs ?? defaultWindowMs());
  if (!key) throw new Error('rate limit key is required');
  if (!Number.isFinite(max) || max <= 0) throw new Error('rate limit must be a positive number');
  if (!Number.isFinite(window) || window <= 0) throw new Error('window must be a positive number');

  const now = new Date();
  // 单文档原子更新：桶不存在/已过期 → 计数 1 并开启新窗口；未过期 → 在原窗口内 +1。
  // upsert 与 pipeline 组合保证并发首次请求不会重复建桶或抛重复键。
  const entry = await RateLimitEntry.findOneAndUpdate(
    { bucket: key },
    [
      {
        $set: {
          count: {
            $cond: [{ $gt: ['$expiresAt', now] }, { $add: [{ $ifNull: ['$count', 0] }, 1] }, 1],
          },
          windowStart: { $cond: [{ $gt: ['$expiresAt', now] }, '$windowStart', now] },
          expiresAt: { $cond: [{ $gt: ['$expiresAt', now] }, '$expiresAt', { $add: [now, window] }] },
        },
      },
    ],
    { upsert: true, returnDocument: 'after', updatePipeline: true }
  );

  const count = Number(entry.count || 0);
  return {
    allowed: count <= max,
    count,
    limit: max,
    retryAfterSeconds: Math.max(0, Math.ceil((new Date(entry.expiresAt).getTime() - now.getTime()) / 1000)),
  };
}

module.exports = { rateLimitHit };
