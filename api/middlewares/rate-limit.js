'use strict';

/**
 * 轻量固定窗口速率限制（L09）。
 *
 * 不引入额外依赖：按客户端地址分桶计数，超限返回 429 JSON。
 * 仅限制请求频率，不保存请求内容；进程内存态，重启即清空。
 */

const buckets = new Map();

function clientKey(req) {
  return req.ip || req.connection?.remoteAddress || 'unknown';
}

function createRateLimiter({ windowMs = 60000, max = 300, prefix = 'rl' } = {}) {
  return function rateLimit(req, res, next) {
    const now = Date.now();
    const key = `${prefix}:${clientKey(req)}`;
    let bucket = buckets.get(key);
    if (!bucket || now - bucket.startedAt >= windowMs) {
      bucket = { startedAt: now, count: 0 };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    const retryAfterSec = Math.max(1, Math.ceil((bucket.startedAt + windowMs - now) / 1000));
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, max - bucket.count)));
    if (bucket.count > max) {
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({ status: false, message: 'Too many requests' });
    }
    return next();
  };
}

function clearRateLimits() {
  buckets.clear();
}

module.exports = { createRateLimiter, clearRateLimits };
