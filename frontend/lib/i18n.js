import {
  LANGS as LOCALE_LANGS,
  DEFAULT_LOCALE,
  FALLBACK_CODE,
  normalizeLocale,
  getLangMeta as getLocaleMeta,
} from './locale';

// The first document carries the current language and its fallback. Only a
// client-side switch to a third language needs the rest of the catalog.
let i18nData = typeof window === 'undefined'
  ? require('./i18nData.json')
  : JSON.parse(document.getElementById('site-messages')?.textContent || '{}');

export async function ensureLanguage(code) {
  if (!i18nData[code]) i18nData = (await import('./i18nData.json')).default;
}

// 22 语言（顺序与原版一致）。LANGS 为对外目录：内部 code + 标准区域 tag。
export const LANGS = LOCALE_LANGS.map(({ code, tag, flag, name, rtl }) => ({
  code,
  tag,
  flag,
  name,
  rtl,
}));

// 默认语言（无已存语言时使用的语言）：zh-CN → 内部代码 zh
export const DEFAULT_LANG = getLocaleMeta(DEFAULT_LOCALE).code;

// 键缺失时的回退语言（与原版一致：回退英文，而非默认语言）
export const FALLBACK_LANG = FALLBACK_CODE;

// lang 可能是内部代码（zh/zht/es）或标准标签（zh-CN/zh-Hant/es-MX），统一归一化。
function resolveLangCode(lang) {
  return getLocaleMeta(normalizeLocale(lang) || lang).code;
}

export function getLangDir(lang) {
  return getLocaleMeta(lang).rtl ? 'rtl' : 'ltr';
}

export function getLangMeta(lang) {
  return getLocaleMeta(lang);
}

function lookup(dict, key) {
  return key.split('.').reduce((acc, k) => (acc == null ? acc : acc[k]), dict);
}

// 翻译：t(lang, 'home.playNow', { count: 3 })
// lang 同时接受旧内部代码（zht）与标准区域标签（zh-Hant）。
export function t(lang, key, vars) {
  const code = resolveLangCode(lang);
  const dict = i18nData[code] || i18nData[DEFAULT_LANG];
  let text = lookup(dict, key);
  if (text == null) {
    // 回退到英文，再回退到 key
    text = lookup(i18nData[FALLBACK_LANG], key);
  }
  if (text == null) return key;
  if (typeof vars === 'object' && vars) {
    Object.keys(vars).forEach((k) => {
      text = String(text).split('{' + k + '}').join(vars[k]);
    });
  }
  return text;
}

export function flatKeys(lang) {
  const dict = i18nData[resolveLangCode(lang)] || {};
  const out = {};
  const walk = (obj, prefix) => {
    Object.keys(obj).forEach((k) => {
      const v = obj[k];
      if (typeof v === 'object' && v !== null) walk(v, prefix + k + '.');
      else out[prefix + k] = v;
    });
  };
  walk(dict, '');
  return out;
}
