'use strict';

/**
 * 内容本地化唯一口径（L36，见 docs/plans/adr-localized-catalog.md）。
 *
 * - 存储：模型用 `*Localized` 的 Map<BCP47, String>；标量字段保留为默认语言事实源；
 * - 读取：resolveLocalized 走固定回退链（精确 → 同主语言 → en-US → zh-CN → 标量兜底）；
 * - 归一化：与 frontend/lib/locale.js、admin/lib/locales.js 使用同一标签集合
 *   （tests/config/localized-catalog.test.cjs 做三端集合一致性校验）。
 *
 * 本模块只处理纯数据形状，不触碰数据库与 HTTP，便于单元测试与跨端复用。
 */

const LOCALE_TAGS = Object.freeze([
  'en-US',
  'zh-CN',
  'zh-Hant',
  'ar-SA',
  'bn-BD',
  'fr-FR',
  'de-DE',
  'hi-IN',
  'it-IT',
  'id-ID',
  'ja-JP',
  'ko-KR',
  'mr-IN',
  'pt-BR',
  'ru-RU',
  'es-MX',
  'sw-KE',
  'tr-TR',
  'te-IN',
  'ta-IN',
  'ur-PK',
  'vi-VN',
]);

// 默认语言来源：后台凭证中心 active「站点 · 默认语言」投影的 DEFAULT_LANGUAGE；
// 未投影或值不受支持时保持历史默认 zh-CN（见文件尾部解析）。
let DEFAULT_LOCALE = 'zh-CN';
// 回退顺序：英文为站点通用第二语言，再回落默认语言。
let FALLBACK_LOCALES = Object.freeze(['en-US', DEFAULT_LOCALE]);
// 内部代码 / 旧别名 → 标准区域标签（与前端 ALIASES 对齐）。
const ALIASES = Object.freeze({
  en: 'en-US',
  zh: 'zh-CN',
  zht: 'zh-Hant',
  ar: 'ar-SA',
  bn: 'bn-BD',
  fr: 'fr-FR',
  de: 'de-DE',
  hi: 'hi-IN',
  it: 'it-IT',
  id: 'id-ID',
  ja: 'ja-JP',
  ko: 'ko-KR',
  mr: 'mr-IN',
  pt: 'pt-BR',
  ru: 'ru-RU',
  es: 'es-MX',
  sw: 'sw-KE',
  tr: 'tr-TR',
  te: 'te-IN',
  ta: 'ta-IN',
  ur: 'ur-PK',
  vi: 'vi-VN',
  'zh-tw': 'zh-Hant',
  'zh-hk': 'zh-Hant',
  'zh-mo': 'zh-Hant',
  'zh-hant': 'zh-Hant',
  'zh-sg': 'zh-CN',
  'zh-my': 'zh-CN',
  'zh-hans': 'zh-CN',
  'pt-pt': 'pt-BR',
  'en-gb': 'en-US',
});

const TAG_SET = new Set(LOCALE_TAGS);
const TAG_PATTERN = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

// 标准标签自身必须可被归一化（大小写不敏感），否则 'fr-FR' 会被当成非法值。
const ALIAS_LOOKUP = { ...ALIASES };
for (const tag of LOCALE_TAGS) ALIAS_LOOKUP[tag.toLowerCase()] = tag;

function normalizeLocale(input) {
  if (typeof input !== 'string') return null;
  const key = input.trim().toLowerCase().replace(/_/g, '-');
  if (!key) return null;
  if (Object.hasOwn(ALIAS_LOOKUP, key)) return ALIAS_LOOKUP[key];
  if (TAG_PATTERN.test(key) && TAG_SET.has(key)) return key;
  return null;
}

function isSupportedLocale(input) {
  return normalizeLocale(input) !== null;
}

// 在归一化表就绪后解析凭证投影值；非法值失败关闭到 zh-CN。
DEFAULT_LOCALE = normalizeLocale(process.env.DEFAULT_LANGUAGE) || 'zh-CN';
FALLBACK_LOCALES = Object.freeze(['en-US', DEFAULT_LOCALE]);

function getLocales() {
  return [...LOCALE_TAGS];
}

function getDefaultLocale() {
  return DEFAULT_LOCALE;
}

function primaryOf(tag) {
  return String(tag || '')
    .trim()
    .toLowerCase()
    .split('-')[0];
}

/** Mongoose Map / 普通对象 / 数组统一成「非空字符串键值」的普通对象（确定性排序键）。 */
function toPlainObject(map) {
  const out = {};
  if (!map) return out;
  let entries;
  if (typeof map.entries === 'function' && typeof map.forEach === 'function') {
    entries = [];
    map.forEach((value, key) => entries.push([String(key), value]));
  } else if (Array.isArray(map)) {
    entries = map;
  } else if (typeof map === 'object') {
    entries = Object.entries(map);
  } else {
    return out;
  }
  for (const [rawKey, value] of entries) {
    if (value == null) continue;
    if (Array.isArray(value)) {
      const list = value.filter((v) => typeof v === 'string' && v.trim()).map((v) => v.trim());
      if (list.length) out[String(rawKey)] = list;
      continue;
    }
    if (typeof value !== 'string') continue;
    const text = value.trim();
    if (text) out[String(rawKey)] = text;
  }
  return out;
}

function nonEmptyKeys(src) {
  return Object.keys(src).filter((k) => src[k] != null && !(typeof src[k] === 'string' && !src[k])).sort();
}

/** 在同主语言的已录入键中取确定性第一个。 */
function pickSamePrimary(src, keys, locale) {
  const primary = primaryOf(locale);
  const candidates = keys.filter((k) => primaryOf(k) === primary);
  return candidates.length ? src[candidates[0]] : undefined;
}

/**
 * 单值回退解析。返回 { value, source, locale }。
 * source: exact | same-primary | fallback:<tag> | legacy | default-empty
 */
function resolveLocalized(map, locale, { legacy = '' } = {}) {
  const src = toPlainObject(map);
  const keys = nonEmptyKeys(src);
  const requested = normalizeLocale(locale) || DEFAULT_LOCALE;
  const legacyText = typeof legacy === 'string' ? legacy.trim() : '';

  if (keys.length) {
    if (Object.hasOwn(src, requested)) {
      return { value: src[requested], source: 'exact', locale: requested };
    }
    const same = pickSamePrimary(src, keys, requested);
    if (same != null) return { value: same, source: 'same-primary', locale: requested };
    for (const tag of FALLBACK_LOCALES) {
      if (Object.hasOwn(src, tag)) return { value: src[tag], source: `fallback:${tag}`, locale: requested };
      const fbSame = pickSamePrimary(src, keys, tag);
      if (fbSame != null) return { value: fbSame, source: `fallback:${tag}`, locale: requested };
    }
  }
  if (legacyText) return { value: legacyText, source: 'legacy', locale: requested };
  const any = keys[0];
  if (any != null) return { value: src[any], source: 'default-empty', locale: requested };
  return { value: '', source: 'default-empty', locale: requested };
}

/**
 * 便捷读取：优先 *Localized Map，缺失时回退标量字段。
 * 例如 pickLocalized(doc, 'name', 'zh-Hant', { legacy: doc.name })
 */
function pickLocalized(doc, field, locale, options = {}) {
  const mapValue = doc ? doc[`${field}Localized`] : null;
  const explicitLegacy = Object.hasOwn(options, 'legacy') ? options.legacy : doc ? doc[field] : '';
  const src = toPlainObject(mapValue);
  // 标量字段是默认语言（zh-CN）事实源：Map 缺少默认键时把它作为默认条目参与回退，
  // 这样「只录了英文、中文仍是旧标量」的剧集对中文用户仍显示中文。
  const legacyText = typeof explicitLegacy === 'string' ? explicitLegacy.trim() : '';
  const hasUsableKey = nonEmptyKeys(src).length > 0;
  if (!hasUsableKey) {
    return resolveLocalized(null, locale, { legacy: explicitLegacy });
  }
  if (legacyText && !Object.hasOwn(src, DEFAULT_LOCALE)) {
    src[DEFAULT_LOCALE] = legacyText;
  }
  return resolveLocalized(src, locale, { legacy: '' });
}

/** 列表型本地化（如别名），回退到空数组。 */
function pickLocalizedList(map, locale) {
  const result = resolveLocalized(map, locale, { legacy: '' });
  return Array.isArray(result.value) ? result.value : [];
}

/**
 * 入库前的规范化：仅保留可识别标签，值为去空字符串；数组裁剪空白项。
 * 用于后台提交与迁移回填，保证索引键稳定。
 */
function coerceLocalizedMap(input) {
  const src = toPlainObject(input);
  const out = {};
  for (const key of Object.keys(src).sort()) {
    const normalized = normalizeLocale(key);
    if (!normalized) continue;
    const value = src[key];
    if (Array.isArray(value)) {
      const list = value.filter((v) => typeof v === 'string' && v.trim()).map((v) => v.trim());
      if (list.length) out[normalized] = list;
    } else if (typeof value === 'string' && value.trim()) {
      out[normalized] = value.trim();
    }
  }
  return out;
}

/**
 * 入库前规范化后台提交：修正各 *Localized 键；
 * 若提交了默认语言（zh-CN）条目，同步写标量字段，保持旧接口事实源一致。
 */
const LOCALIZED_STRING_FIELDS = Object.freeze([
  'name',
  'description',
  'thumbnail',
  'banner',
]);

function applyLocalizedInput(body = {}) {
  if (!body || typeof body !== 'object') return body;
  for (const field of LOCALIZED_STRING_FIELDS) {
    const key = `${field}Localized`;
    if (body[key] == null) continue;
    const map = coerceLocalizedMap(body[key]);
    body[key] = map;
    if (Object.hasOwn(map, DEFAULT_LOCALE)) body[field] = map[DEFAULT_LOCALE];
  }
  if (body.aliasesLocalized != null) {
    body.aliasesLocalized = coerceLocalizedMap(body.aliasesLocalized);
  }
  return body;
}

/** 请求侧 locale 解析：?locale= 或 x-locale 头；非法值回落默认。 */
function resolveRequestLocale(req) {
  const fromQuery = req && req.query ? req.query.locale : null;
  const normalized = normalizeLocale(fromQuery);
  if (normalized) return normalized;
  const fromHeader = req && req.headers ? req.headers['x-locale'] : null;
  return normalizeLocale(fromHeader) || DEFAULT_LOCALE;
}

/** 后台预览：一次解析多个字段并标注命中来源。 */
function buildLocalizedPreview(doc, locale, fields) {
  const requested = normalizeLocale(locale) || DEFAULT_LOCALE;
  const out = { locale: requested, fields: {} };
  for (const field of fields) {
    const picked = pickLocalized(doc, field, requested);
    out.fields[field] = { value: picked.value, source: picked.source };
  }
  return out;
}

module.exports = {
  LOCALE_TAGS,
  DEFAULT_LOCALE,
  FALLBACK_LOCALES,
  ALIASES,
  normalizeLocale,
  isSupportedLocale,
  getLocales,
  getDefaultLocale,
  toPlainObject,
  resolveLocalized,
  pickLocalized,
  pickLocalizedList,
  coerceLocalizedMap,
  applyLocalizedInput,
  resolveRequestLocale,
  buildLocalizedPreview,
};
