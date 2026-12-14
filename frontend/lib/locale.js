'use strict';

/**
 * 语言地区（locale）唯一口径（L33）。
 *
 * - 对外使用标准 BCP47 区域标签（zh-CN / zh-Hant / es-MX / pt-BR ...）；
 * - 内部语言包仍按主语言代码（en / zh / zht ...）索引，通过本文件双向映射；
 * - 旧链接前缀（zht、zh-TW、各主语言代码等）统一归一化为标准标签；
 * - 解析优先级：显式 URL 路由 > 用户手选（cookie/localStorage）> 浏览器偏好 > 默认。
 *
 * 本文件保持 CommonJS：既可以被 next.config.js / _document.js 直接 require，
 * 也可以被 node --test 的 CJS 用例直接加载。
 */

// 22 个语言：内部代码 + 标准区域标签（目标市场）+ 展示信息
const LANGS = [
  { code: 'en', tag: 'en-US', flag: 'us', name: 'English', rtl: false },
  { code: 'zh', tag: 'zh-CN', flag: 'cn', name: '中文', rtl: false },
  { code: 'zht', tag: 'zh-Hant', flag: 'tw', name: '繁體中文', rtl: false },
  { code: 'ar', tag: 'ar-SA', flag: 'sa', name: 'العربية', rtl: true },
  { code: 'bn', tag: 'bn-BD', flag: 'bd', name: 'বাংলা', rtl: false },
  { code: 'fr', tag: 'fr-FR', flag: 'fr', name: 'Français', rtl: false },
  { code: 'de', tag: 'de-DE', flag: 'de', name: 'Deutsch', rtl: false },
  { code: 'hi', tag: 'hi-IN', flag: 'in', name: 'हिन्दी', rtl: false },
  { code: 'it', tag: 'it-IT', flag: 'it', name: 'Italiano', rtl: false },
  { code: 'id', tag: 'id-ID', flag: 'id', name: 'Bahasa Indonesia', rtl: false },
  { code: 'ja', tag: 'ja-JP', flag: 'jp', name: '日本語', rtl: false },
  { code: 'ko', tag: 'ko-KR', flag: 'kr', name: '한국어', rtl: false },
  { code: 'mr', tag: 'mr-IN', flag: 'in', name: 'मराठी', rtl: false },
  { code: 'pt', tag: 'pt-BR', flag: 'br', name: 'Português', rtl: false },
  { code: 'ru', tag: 'ru-RU', flag: 'ru', name: 'Русский', rtl: false },
  { code: 'es', tag: 'es-MX', flag: 'mx', name: 'Español', rtl: false },
  { code: 'sw', tag: 'sw-KE', flag: 'ke', name: 'Kiswahili', rtl: false },
  { code: 'tr', tag: 'tr-TR', flag: 'tr', name: 'Türkçe', rtl: false },
  { code: 'te', tag: 'te-IN', flag: 'in', name: 'తెలుగు', rtl: false },
  { code: 'ta', tag: 'ta-IN', flag: 'in', name: 'தமிழ்', rtl: false },
  { code: 'ur', tag: 'ur-PK', flag: 'pk', name: 'اردو', rtl: true },
  { code: 'vi', tag: 'vi-VN', flag: 'vn', name: 'Tiếng Việt', rtl: false },
];

const DEFAULT_LOCALE = 'zh-CN';
const FEATURED_LOCALES = ['zh-CN', 'en-US', 'ja-JP', 'ko-KR', 'id-ID', 'vi-VN', 'pt-BR', 'es-MX'];
const FALLBACK_CODE = 'en';
const LOCALE_COOKIE = 'app_locale';
const LOCALE_STORAGE_KEY = 'app_lang'; // 兼容既有 localStorage 键
const COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

const TAG_TO_LANG = new Map(LANGS.map((l) => [l.tag, l]));
const CODE_TO_TAG = new Map(LANGS.map((l) => [l.code, l.tag]));
const TAG_SET = new Set(LANGS.map((l) => l.tag));

// 旧链接/旧内部代码别名：全部指向标准标签。
// zht（原繁体内部代码）以及常见地区变体（zh-TW/zh-HK/zh-SG/pt-PT 等）都收敛到目录标签。
const ALIASES = new Map();
for (const l of LANGS) {
  ALIASES.set(l.code.toLowerCase(), l.tag);
  ALIASES.set(l.tag.toLowerCase(), l.tag);
}
Object.entries({
  zht: 'zh-Hant',
  'zh-tw': 'zh-Hant',
  'zh-hk': 'zh-Hant',
  'zh-mo': 'zh-Hant',
  'zh-hant': 'zh-Hant',
  'zh-sg': 'zh-CN',
  'zh-my': 'zh-CN',
  'zh-hans': 'zh-CN',
  'pt-pt': 'pt-BR',
  'en-gb': 'en-US',
}).forEach(([alias, tag]) => {
  if (TAG_SET.has(tag)) ALIASES.set(alias, tag);
});

const TAG_PATTERN = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

function normalizeLocale(input) {
  if (typeof input !== 'string') return null;
  const key = input.trim().toLowerCase().replace(/_/g, '-');
  if (!key) return null;
  if (ALIASES.has(key)) return ALIASES.get(key);
  if (TAG_PATTERN.test(key) && TAG_SET.has(key)) return key;
  return null;
}

function isSupportedLocale(input) {
  return normalizeLocale(input) !== null;
}

// 仅控制站点语言菜单。直达链接、内容筛选和字幕仍使用完整目录。
function getMenuLanguages(tags) {
  if (!Array.isArray(tags) || !tags.length) return LANGS;
  const allowed = new Set(tags.map(normalizeLocale));
  const options = LANGS.filter((item) => allowed.has(item.tag));
  return options.length ? options : LANGS;
}

// Presentation order only. Keep the stored selection, locale routes and media filters independent.
function getLanguageChoices(tags) {
  const options = getMenuLanguages(tags);
  return [
    ...FEATURED_LOCALES.map((tag) => TAG_TO_LANG.get(tag)).filter((item) => options.includes(item)),
    ...options.filter((item) => !FEATURED_LOCALES.includes(item.tag)),
  ];
}

function getLangMeta(locale) {
  const tag = normalizeLocale(locale) || DEFAULT_LOCALE;
  return TAG_TO_LANG.get(tag) || TAG_TO_LANG.get(DEFAULT_LOCALE);
}

function getLangCode(locale) {
  return getLangMeta(locale).code;
}

function getTagForCode(code) {
  return CODE_TO_TAG.get(String(code || '').toLowerCase()) || DEFAULT_LOCALE;
}

function getLangDir(locale) {
  return getLangMeta(locale).rtl ? 'rtl' : 'ltr';
}

function getLocales() {
  return LANGS.map((l) => l.tag);
}

function getDefaultLocale() {
  return DEFAULT_LOCALE;
}

function getFallbackCode() {
  return FALLBACK_CODE;
}

/**
 * 解析 Accept-Language 为最匹配的标准标签。
 * 先精确命中（含地区），再按主语言回退；q 值仅在同档内排序。
 */
function matchBrowserLanguage(acceptLanguage) {
  if (typeof acceptLanguage !== 'string' || !acceptLanguage.trim()) return null;
  const ranges = acceptLanguage
    .split(',')
    .map((part) => {
      const [name, ...params] = part.trim().split(';');
      let q = 1;
      for (const p of params) {
        const match = /^\s*q\s*=\s*([0-9.]+)\s*$/i.exec(p);
        if (match) q = Number(match[1]);
      }
      return { raw: name.trim().toLowerCase(), q: Number.isFinite(q) ? q : 0 };
    })
    .filter((item) => item.raw && item.raw !== '*' && item.q > 0)
    .sort((a, b) => b.q - a.q);

  for (const item of ranges) {
    const exact = normalizeLocale(item.raw);
    if (exact) return exact;
    const primary = item.raw.split('-')[0];
    for (const l of LANGS) {
      if (l.code === primary) return l.tag;
    }
  }
  return null;
}

/**
 * 初始语言解析（客户端/服务端共用纯函数）。
 * 优先级：显式 URL 路由 > 已存手选 > 浏览器偏好 > 默认。
 */
function resolveInitialLocale({ urlLocale, storedLocale, acceptLanguage } = {}) {
  const fromUrl = normalizeLocale(urlLocale);
  if (fromUrl) return { locale: fromUrl, source: 'url' };
  const stored = normalizeLocale(storedLocale);
  if (stored) return { locale: stored, source: 'stored' };
  const browser = matchBrowserLanguage(acceptLanguage);
  if (browser) return { locale: browser, source: 'browser' };
  return { locale: DEFAULT_LOCALE, source: 'default' };
}

function parseCookieHeader(header) {
  const out = {};
  if (typeof header !== 'string' || !header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(value);
  }
  return out;
}

function getStoredLocaleFromCookies(header) {
  return normalizeLocale(parseCookieHeader(header)[LOCALE_COOKIE]);
}

function serializeLocaleCookie(locale) {
  const tag = normalizeLocale(locale) || DEFAULT_LOCALE;
  return `${LOCALE_COOKIE}=${encodeURIComponent(tag)}; Path=/; Max-Age=${COOKIE_MAX_AGE}; SameSite=Lax`;
}

/**
 * 历史链接重定向表：把旧前缀（内部代码、zht、地区变体）收敛到标准标签。
 * 仅列出非标准标签的别名；标准标签由 Next i18n 自身处理。
 */
// ===== L95：邮件凭证页唯一口径 =====
// H5 验证/重置与后台重置页属于凭证入口：必须带安全响应头、不得被收录，
// 且与前端归因（lib/analytics.js）共用同一套路径识别，避免地区前缀/别名漂移。
const CREDENTIAL_PATHNAMES = ['/verify-email', '/reset-password'];
// 标准区域标签（zh-CN）与旧别名前缀（zht、zh-tw、pt-pt 等）
const LOCALE_PATH_PREFIX_RE = /^\/[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*(?=\/|$)/;

function normalizeCredentialPathname(pathname) {
  const stripped = String(pathname || '').replace(LOCALE_PATH_PREFIX_RE, '');
  return stripped === '' ? '/' : stripped;
}

function isCredentialPathname(pathname) {
  const normalized = normalizeCredentialPathname(pathname);
  return CREDENTIAL_PATHNAMES.some((p) => normalized === p || normalized.startsWith(`${p}/`));
}

/** next.config headers() 的 source 列表：默认语言（无前缀）+ 标准标签/旧别名前缀。 */
function getCredentialHeaderSources() {
  return [
    ...CREDENTIAL_PATHNAMES,
    ...CREDENTIAL_PATHNAMES.map((p) => `/:locale([a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)${p}`),
  ];
}

const CREDENTIAL_SECURITY_HEADERS = [
  { key: 'Cache-Control', value: 'no-store, max-age=0' },
  { key: 'Referrer-Policy', value: 'no-referrer' },
  { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
];

function getLegacyLocaleRedirects() {
  // 标准标签自身由 Next i18n 处理，只重定向旧别名（内部代码与地区变体）。
  const aliases = [...ALIASES.keys()].filter((key) => normalizeLocale(key) !== key.toLowerCase());
  return aliases.map((alias) => ({
    source: `/${alias}/:path*`,
    destination: `/${normalizeLocale(alias)}/:path*`,
    permanent: true,
  }));
}

module.exports = {
  LANGS,
  FEATURED_LOCALES,
  getLanguageChoices,
  DEFAULT_LOCALE,
  FALLBACK_CODE,
  LOCALE_COOKIE,
  LOCALE_STORAGE_KEY,
  COOKIE_MAX_AGE,
  normalizeLocale,
  isSupportedLocale,
  getLangMeta,
  getMenuLanguages,
  getLangCode,
  getTagForCode,
  getLangDir,
  getLocales,
  getDefaultLocale,
  getFallbackCode,
  matchBrowserLanguage,
  resolveInitialLocale,
  parseCookieHeader,
  getStoredLocaleFromCookies,
  serializeLocaleCookie,
  getLegacyLocaleRedirects,
  CREDENTIAL_PATHNAMES,
  normalizeCredentialPathname,
  isCredentialPathname,
  getCredentialHeaderSources,
  CREDENTIAL_SECURITY_HEADERS,
};
