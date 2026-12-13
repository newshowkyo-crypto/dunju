'use strict';

/**
 * 网络与请求边界集中配置（L09）。
 *
 * 所有跨环境差异只在本文件解析：CORS 来源白名单、反向代理信任、请求超时、
 * 请求体上限、速率限制参数、后台访问入口与兼容路径开关。
 * 生产/预发布（NODE_ENV=production）对 CORS 与后台入口采取失败关闭策略：
 * 未显式配置即拒绝，而不是沿用开发默认值。
 */

const DEV_CORS_ORIGINS = [
  'http://127.0.0.1:82',
  'http://localhost:82',
  'http://127.0.0.1:83',
  'http://localhost:83',
];

const DEFAULT_BODY_LIMIT = '50mb';
const MAX_BODY_LIMIT = 64 * 1024 * 1024;
const BODY_LIMIT_PATTERN = /^([1-9]\d*)(kb|mb)$/i;

function parseList(value) {
  return String(value === undefined || value === null ? '' : value)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function parsePositiveInt(value, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = String(value === undefined || value === null || value === '' ? '' : value).trim();
  if (!raw) return fallback;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`配置必须为正整数：${value}`);
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`配置超出允许范围 [${min}, ${max}]：${value}`);
  }
  return parsed;
}

function parseBodyLimit(value) {
  const raw = String(value || DEFAULT_BODY_LIMIT).trim();
  const match = BODY_LIMIT_PATTERN.exec(raw);
  if (!match) {
    throw new Error(`BODY_LIMIT 格式无效（示例 50mb）：${raw}`);
  }
  const bytes = Number(match[1]) * (match[2].toLowerCase() === 'mb' ? 1024 * 1024 : 1024);
  if (bytes > MAX_BODY_LIMIT) {
    throw new Error(`BODY_LIMIT 不得超过 64mb：${raw}`);
  }
  return raw;
}

function resolveCors(env = process.env) {
  const nodeEnv = String(env.NODE_ENV || 'development');
  let origins;
  if (String(env.CORS_ALLOW_ORIGINS || '').trim()) {
    origins = parseList(env.CORS_ALLOW_ORIGINS);
  } else if (nodeEnv === 'production') {
    // 失败关闭：生产必须显式列出 H5/后台来源，否则不允许任何跨域浏览器调用。
    origins = [];
  } else {
    origins = DEV_CORS_ORIGINS.slice();
  }

  if (origins.includes('*')) {
    throw new Error('CORS_ALLOW_ORIGINS 禁止通配符 *，必须逐项列出来源');
  }
  for (const origin of origins) {
    let url;
    try {
      url = new URL(origin);
    } catch {
      throw new Error(`CORS_ALLOW_ORIGINS 含非法来源（需完整 http/https origin）：${origin}`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error(`CORS_ALLOW_ORIGINS 仅支持 http/https：${origin}`);
    }
  }

  const allowed = new Set(origins);
  // cors 中间件把函数形式的 origin 当作回调式用法：origin(requestOrigin, cb)。
  // 白名单为空时返回 false（不挂任何 CORS 头，浏览器跨域调用被拒）。
  const origin = allowed.size
    ? (requestOrigin, callback) =>
        callback(null, allowed.has(requestOrigin) ? requestOrigin : false)
    : false;
  return { origin, credentials: false, maxAge: 600, allowedOrigins: origins, isAllowedOrigin: (candidate) => allowed.has(candidate) };
}

function resolveTrustProxy(env = process.env) {
  const raw = String(env.TRUST_PROXY || '').trim();
  if (!raw) return false;
  if (raw === 'loopback' || raw === 'uniquelocal' || raw === 'linklocal') return raw;
  if (/^\d+$/.test(raw)) {
    const hops = Number(raw);
    if (hops < 0 || hops > 32) throw new Error(`TRUST_PROXY 跳数超出范围 [0, 32]：${raw}`);
    return hops;
  }
  throw new Error(`TRUST_PROXY 仅支持 loopback/uniquelocal/linklocal/0-32：${raw}`);
}

function resolveTimeouts(env = process.env) {
  return {
    requestTimeoutMs: parsePositiveInt(env.REQUEST_TIMEOUT_MS, 30000, { min: 1000, max: 300000 }),
  };
}

function resolveRateLimits(env = process.env) {
  return {
    windowMs: parsePositiveInt(env.RATE_LIMIT_WINDOW_MS, 60000, { min: 1000, max: 3600000 }),
    globalMax: parsePositiveInt(env.RATE_LIMIT_MAX, 300, { min: 1, max: 100000 }),
    authMax: parsePositiveInt(env.AUTH_RATE_LIMIT_MAX, 30, { min: 1, max: 10000 }),
  };
}

function resolveAdminAccess(env = process.env) {
  const hosts = parseList(env.ADMIN_ACCESS_HOSTS);
  for (const host of hosts) {
    if (!/^[a-z0-9.-]+(:\d+)?$/i.test(host)) {
      throw new Error(`ADMIN_ACCESS_HOSTS 含非法主机（仅 hostname[:port]）：${host}`);
    }
  }
  // 旧版 banner 直挂路径（/banner、/admin/banner）无第一方调用方，默认关闭；
  // 需要兼容时显式置为精确 'true'。
  const legacyBannerPaths = String(env.ADMIN_LEGACY_BANNER_PATHS || '').trim() === 'true';
  return { allowedHosts: hosts, legacyBannerPaths };
}

/**
 * G1：动态 CORS 中间件。后台在凭证中心启用/停用 site.corsOrigins 后立即生效，
 * 不依赖 app 启动时缓存的 netConfig（热加载）。失败关闭：解析异常时不挂任何 CORS 头。
 */
function createRuntimeCorsMiddleware() {
  const corsLib = require('cors');
  // cors 不支持把函数当作 options 本体，必须放在 origin 字段（见 cors/lib/index.js configureOrigin）。
  return corsLib({
    credentials: false,
    maxAge: 600,
    origin: (requestOrigin, callback) => {
      try {
        const resolved = resolveCors(process.env);
        if (!resolved.isAllowedOrigin(requestOrigin)) return callback(null, false);
        return callback(null, requestOrigin);
      } catch {
        return callback(null, false);
      }
    },
  });
}

function ipToInt(value) {
  const parts = String(value).split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null;
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

function ipInCidr(candidate, cidr) {
  const [network, bitsRaw] = String(cidr).split('/');
  const bits = Number(bitsRaw);
  const candidateInt = ipToInt(candidate);
  const networkInt = ipToInt(network);
  if (candidateInt == null || networkInt == null || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return ((candidateInt & mask) >>> 0) === ((networkInt & mask) >>> 0);
}

/**
 * G1：运行时反向代理信任函数。读取 site.proxyTrustedHosts（TRUSTED_PROXY_HOSTS）投影，
 * 支持精确 IP、CIDR 与 loopback；每次请求解析，后台变更后无需重启。
 */
function createRuntimeTrustProxy() {
  return function runtimeTrustProxy(addr) {
    const raw = String(process.env.TRUSTED_PROXY_HOSTS || '').trim();
    if (!raw) return false;
    const entries = parseList(raw);
    if (entries.includes('*')) return true;
    const target = String(addr || '').toLowerCase();
    for (const entry of entries) {
      const normalized = entry.toLowerCase();
      if (normalized === 'loopback' && (target === '127.0.0.1' || target === '::1' || target.startsWith('127.'))) {
        return true;
      }
      if (normalized === target) return true;
      if (normalized.includes('/') && ipInCidr(target, normalized)) return true;
    }
    return false;
  };
}

function loadNetConfig(env = process.env) {
  return {
    nodeEnv: String(env.NODE_ENV || 'development'),
    cors: resolveCors(env),
    trustProxy: resolveTrustProxy(env),
    bodyLimit: parseBodyLimit(env.BODY_LIMIT),
    timeouts: resolveTimeouts(env),
    rateLimits: resolveRateLimits(env),
    adminAccess: resolveAdminAccess(env),
  };
}

module.exports = {
  DEV_CORS_ORIGINS,
  loadNetConfig,
  createRuntimeCorsMiddleware,
  createRuntimeTrustProxy,
  ipInCidr,
  resolveCors,
  resolveTrustProxy,
  resolveTimeouts,
  resolveRateLimits,
  resolveAdminAccess,
  parseBodyLimit,
  parsePositiveInt,
};
