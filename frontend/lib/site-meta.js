'use strict';

/**
 * 站点 SEO 元数据唯一口径（L40）。
 *
 * - resolveSiteUrl：NEXT_PUBLIC_SITE_URL 优先，否则按请求头推导（部署在反代后）；
 * - resolvePublishPolicy（L72）：索引只能由「显式配置的站点地址 + 批准域名白名单」
 *   共同开启；仅靠请求头推导的公网主机、预发布域名与异常配置一律 noindex；
 * - isIndexableSite：本机 / 私网主机的低层判断（公网布尔），页面统一走发布策略；
 * - canonical / hreflang：以标准区域标签为前缀，默认语言无前缀；
 * - sitemap.xml / robots.txt：文本直出，只包含「允许公开」的剧集。
 *
 * 本文件保持 CommonJS：页面（含 getServerSideProps）与 node --test 用例共用同一份纯逻辑。
 */

const locale = require('./locale');

const SITE_NAME = 'LumeDrama';
const SITEMAP_PATH = '/sitemap.xml';

const PRIVATE_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0']);

function stripTrailingSlash(value) {
  return String(value || '').replace(/\/+$/, '');
}

function normalizePath(pathname) {
  const raw = String(pathname || '/');
  if (!raw) return '/';
  return raw.startsWith('/') ? raw : `/${raw}`;
}

function firstForwardedProto(headers) {
  const raw = headers['x-forwarded-proto'];
  if (typeof raw !== 'string') return null;
  const first = raw.split(',')[0].trim().toLowerCase();
  return first === 'https' ? 'https' : first === 'http' ? 'http' : null;
}

/**
 * 站点绝对根地址。优先 NEXT_PUBLIC_SITE_URL；缺失时按请求头推导。
 */
function resolveSiteUrl({ req = null, env = process.env } = {}) {
  const fromEnv = String(env.NEXT_PUBLIC_SITE_URL || '').trim();
  if (fromEnv) return stripTrailingSlash(fromEnv);

  const headers = (req && req.headers) || {};
  const host = headers['x-forwarded-host'] || headers.host;
  if (!host) return '';
  const proto = firstForwardedProto(headers) || 'http';
  return stripTrailingSlash(`${proto}://${host}`);
}

function isPrivateHostname(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (PRIVATE_HOSTS.has(host)) return true;
  if (/^127\./.test(host)) return true;
  if (/^10\./.test(host)) return true;
  if (/^192\.168\./.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  if (host.endsWith('.local')) return true;
  return false;
}

/** 是否允许搜索引擎索引：本机 / 私网 / 无效地址一律否。 */
function isIndexableSite(siteUrl) {
  try {
    const url = new URL(String(siteUrl || ''));
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    return !isPrivateHostname(url.hostname);
  } catch {
    return false;
  }
}

function parseIndexAllowlist(value) {
  return new Set(
    String(value === undefined || value === null ? '' : value)
      .split(',')
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean)
  );
}

function hostnameOf(siteUrl) {
  try {
    return new URL(String(siteUrl || '')).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * L72 显式发布策略。索引必须同时满足：
 * 1) 显式配置 NEXT_PUBLIC_SITE_URL（拒绝仅由请求头推导的公网主机）；
 * 2) 该地址主机名在 SITE_INDEX_ALLOWLIST 批准白名单内（大小写不敏感、逗号分隔）；
 * 3) 通过 isIndexableSite 的本机/私网/协议校验。
 * 任一条件缺失或解析异常即 noindex（失败关闭）。
 */
function resolvePublishPolicy({ req = null, env = process.env } = {}) {
  const explicit = String(env.NEXT_PUBLIC_SITE_URL || '').trim();
  const siteUrl = resolveSiteUrl({ req, env });
  const allowlist = parseIndexAllowlist(env.SITE_INDEX_ALLOWLIST);
  const host = hostnameOf(siteUrl);
  const indexable = Boolean(explicit) && allowlist.has(host) && isIndexableSite(siteUrl);
  return { siteUrl, indexable, approvedHost: indexable ? host : '' };
}

/** 语言路由前缀：默认语言无前缀（与 next.config i18n 一致）。 */
function localePathPrefix(inputLocale) {
  const tag = locale.normalizeLocale(inputLocale) || locale.getDefaultLocale();
  if (tag === locale.getDefaultLocale()) return '';
  return `/${tag}`;
}

function buildCanonical(siteUrl, inputLocale, pathname) {
  const root = stripTrailingSlash(siteUrl);
  return `${root}${localePathPrefix(inputLocale)}${normalizePath(pathname)}`;
}

/** 从区域标签推导两字母地区码（仅末子标签恰为两个字母时），用于 OG / 数据预取。 */
function regionFromLocale(inputLocale) {
  const tag = locale.normalizeLocale(inputLocale);
  if (!tag) return null;
  const last = tag.split('-').pop();
  return /^[A-Za-z]{2}$/.test(last) ? last.toLowerCase() : null;
}

// L73：内容实际可用语言（标准化后去重）；非数组视为未提供，保持旧全量口径。
function normalizeAvailableLanguages(availableLanguages) {
  if (!Array.isArray(availableLanguages)) return null;
  const wanted = new Set();
  for (const raw of availableLanguages) {
    const tag = locale.normalizeLocale(raw);
    if (tag) wanted.add(tag);
  }
  return wanted;
}

/**
 * hreflang 互链：默认覆盖全部受支持标签；传入 availableLanguages 时只输出内容
 * 实际可公开发布的语言（避免给未翻译页面互链）。x-default 仅在默认语言可用时输出。
 */
function buildHreflangAlternates(siteUrl, inputLocale, pathname, availableLanguages = null) {
  const path = normalizePath(pathname);
  const wanted = normalizeAvailableLanguages(availableLanguages);
  const tags = wanted
    ? locale.getLocales().filter((tag) => wanted.has(tag))
    : locale.getLocales();
  const alternates = tags.map((tag) => ({
    hreflang: tag,
    href: buildCanonical(siteUrl, tag, path),
  }));
  if (!wanted || wanted.has(locale.getDefaultLocale())) {
    alternates.push({
      hreflang: 'x-default',
      href: buildCanonical(siteUrl, locale.getDefaultLocale(), path),
    });
  }
  return alternates;
}

function escapeXml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function formatDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * 站点地图 XML。entries: [{ path, lastModified }]
 * path 允许带查询串，输出前统一做 XML 转义。
 */
function buildSitemapXml(siteUrl, entries) {
  const rows = Array.isArray(entries) ? entries : [];
  const items = rows
    .filter((row) => row && row.path)
    .map((row) => {
      const loc = buildCanonical(siteUrl, locale.getDefaultLocale(), row.path);
      const lastmod = formatDate(row.lastModified);
      // L73：逐条按内容可用语言互链；缺省语言版本的条目沿用全量口径。
      const links = buildHreflangAlternates(
        siteUrl,
        locale.getDefaultLocale(),
        row.path,
        row.languages
      )
        .map(
          (alt) =>
            `    <xhtml:link rel="alternate" hreflang="${escapeXml(alt.hreflang)}" href="${escapeXml(alt.href)}" />`
        )
        .join('\n');
      const parts = [`  <url>`, `    <loc>${escapeXml(loc)}</loc>`];
      if (lastmod) parts.push(`    <lastmod>${escapeXml(lastmod)}</lastmod>`);
      if (links) parts.push(links);
      parts.push('  </url>');
      return parts.join('\n');
    })
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    items,
    '</urlset>',
    '',
  ].join('\n');
}

function buildRobotsTxt({ siteUrl, indexable, sitemapPath = SITEMAP_PATH } = {}) {
  const lines = ['User-agent: *'];
  if (indexable) {
    lines.push('Allow: /', '');
    lines.push(`Sitemap: ${stripTrailingSlash(siteUrl)}${normalizePath(sitemapPath)}`);
  } else {
    lines.push('Disallow: /');
  }
  return `${lines.join('\n')}\n`;
}

module.exports = {
  SITE_NAME,
  SITEMAP_PATH,
  resolveSiteUrl,
  resolvePublishPolicy,
  isIndexableSite,
  localePathPrefix,
  buildCanonical,
  regionFromLocale,
  buildHreflangAlternates,
  escapeXml,
  buildSitemapXml,
  buildRobotsTxt,
};
