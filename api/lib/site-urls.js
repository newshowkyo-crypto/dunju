'use strict';

/**
 * L94：集中解析并校验 H5 / 后台站点源。
 *
 * - 邮件中的验证、找回链接必须来自已配置的站点地址，绝不回退指向 API 或任意本机地址；
 * - 正式发信（SMTP 已配置）或公开部署（public/public-staging/production）要求两个站点
 *   都有显式、HTTPS、非私网的地址，缺失即失败关闭；
 * - 本地隔离矩阵允许 http://127.0.0.1:<port>，但同样必须显式注入。
 */

const PRIVATE_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0']);

function isPrivateHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (PRIVATE_HOSTS.has(host)) return true;
  if (/^127\./.test(host)) return true;
  if (/^10\./.test(host)) return true;
  if (/^192\.168\./.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  return false;
}

function normalizeOrigin(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  // 丢弃 path/query/hash：站点源只取 origin，避免邮件链接带上意外路径前缀。
  return url.origin;
}

function readOrigins(env = process.env) {
  return {
    frontend: normalizeOrigin(env.FRONTEND_URL),
    admin: normalizeOrigin(env.ADMIN_URL),
    // 凭证中心 active「站点 · API 地址」投影；用于绝对 API 引用与部署核对。
    api: normalizeOrigin(env.API_PUBLIC_URL),
  };
}

/**
 * 部署级校验：正式部署必须为两个站点提供 HTTPS 公网地址。
 * 返回错误数组（空表示通过），供 config/env validate 汇总。
 */
function validateDeploymentOrigins(env = process.env) {
  const nodeEnv = String(env.NODE_ENV || '').trim();
  const profile = String(env.APP_DEPLOYMENT || '').trim().toLowerCase();
  const publicDeployment = nodeEnv === 'production' || profile === 'public' || profile === 'public-staging';
  if (!publicDeployment) return [];
  const errors = [];
  const { frontend, admin } = readOrigins(env);
  for (const [key, value] of [['FRONTEND_URL', frontend], ['ADMIN_URL', admin]]) {
    if (!value) {
      errors.push(`部署环境必须显式配置 ${key}（HTTPS 公网地址）`);
      continue;
    }
    if (!/^https:\/\//i.test(value)) errors.push(`${key} 必须使用 HTTPS`);
    if (isPrivateHost(new URL(value).hostname)) errors.push(`${key} 不得为本机或私网地址`);
  }
  return errors;
}

function isPublicDeployment(env = process.env) {
  const nodeEnv = String(env.NODE_ENV || '').trim();
  const profile = String(env.APP_DEPLOYMENT || '').trim().toLowerCase();
  return nodeEnv === 'production' || profile === 'public' || profile === 'public-staging';
}

/** 正式发信条件：已配置 SMTP，或处于公开/生产部署身份。 */
function requiresPublicMailOrigins(env = process.env) {
  return Boolean(String(env.SMTP_URL || '').trim()) || isPublicDeployment(env);
}

function fail(code, message) {
  const err = new Error(message);
  err.code = code;
  throw err;
}

/**
 * 生成邮件链接前解析对应站点源；缺失或不符合公开投递要求时抛错（不生成本机链接）。
 * @param {'client'|'admin'} audience
 */
function mailOrigin(audience, env = process.env) {
  const origins = readOrigins(env);
  const key = audience === 'admin' ? 'admin' : 'frontend';
  const origin = origins[key];
  if (!origin) {
    fail('SITE_ORIGIN_NOT_CONFIGURED', `${audience === 'admin' ? 'ADMIN_URL' : 'FRONTEND_URL'} 未配置，拒绝生成邮件链接`);
  }
  if (requiresPublicMailOrigins(env) && /^http:\/\//i.test(origin)) {
    fail('SITE_ORIGIN_INSECURE', '正式发信要求 FRONTEND_URL/ADMIN_URL 使用 HTTPS');
  }
  return origin;
}

/** 校验待写入 outbox 的链接确实落在对应站点源内，防止误发往其它域。 */
function assertLinkAudience(link, audience, env = process.env) {
  const origin = mailOrigin(audience, env);
  let parsed;
  try {
    parsed = new URL(String(link));
  } catch {
    fail('SITE_ORIGIN_LINK_INVALID', '邮件链接不是合法 URL');
  }
  if (parsed.origin !== origin) {
    fail('SITE_ORIGIN_LINK_MISMATCH', '邮件链接域名与配置站点不一致');
  }
}

module.exports = {
  isPrivateHost,
  normalizeOrigin,
  readOrigins,
  validateDeploymentOrigins,
  requiresPublicMailOrigins,
  mailOrigin,
  assertLinkAudience,
};
