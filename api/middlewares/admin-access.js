'use strict';

/**
 * 后台入口门禁（L09）：仅允许已配置的 Host 进入 /api/admin/*。
 *
 * ADMIN_ACCESS_HOSTS 为空表示不启用门禁（开发/测试默认）；
 * 生产/预发布应按部署平台配置后台域名，避免后台 API 从任意入口可达。
 */

function createAdminAccessGate({ allowedHosts } = {}) {
  const hosts = new Set((allowedHosts || []).map((host) => String(host).toLowerCase()));
  if (!hosts.size) return (req, res, next) => next();

  return function adminAccessGate(req, res, next) {
    const hostHeader = String(req.headers.host || '').split(',')[0].trim().toLowerCase();
    const forwarded = String(req.headers['x-forwarded-host'] || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    const candidates = [hostHeader, forwarded].filter(Boolean);
    if (candidates.some((candidate) => hosts.has(candidate))) return next();
    return res.status(403).json({ status: false, message: 'Admin entry not allowed from this host' });
  };
}

module.exports = { createAdminAccessGate };
