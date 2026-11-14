import i18nData from './i18nData.json';

// 22 语言（顺序与原版一致）
export const LANGS = [
  { code: 'en', flag: 'us', name: 'English', rtl: false },
  { code: 'zh', flag: 'cn', name: '中文', rtl: false },
  { code: 'zht', flag: 'tw', name: '繁體中文', rtl: false },
  { code: 'ar', flag: 'sa', name: 'العربية', rtl: true },
  { code: 'bn', flag: 'bd', name: 'বাংলা', rtl: false },
  { code: 'fr', flag: 'fr', name: 'Français', rtl: false },
  { code: 'de', flag: 'de', name: 'Deutsch', rtl: false },
  { code: 'hi', flag: 'in', name: 'हिन्दी', rtl: false },
  { code: 'it', flag: 'it', name: 'Italiano', rtl: false },
  { code: 'id', flag: 'id', name: 'Indonesia', rtl: false },
  { code: 'ja', flag: 'jp', name: '日本語', rtl: false },
  { code: 'ko', flag: 'kr', name: '한국어', rtl: false },
  { code: 'mr', flag: 'in', name: 'मराठी', rtl: false },
  { code: 'pt', flag: 'pt', name: 'Português', rtl: false },
  { code: 'ru', flag: 'ru', name: 'Русский', rtl: false },
  { code: 'es', flag: 'es', name: 'Español', rtl: false },
  { code: 'sw', flag: 'ke', name: 'Kiswahili', rtl: false },
  { code: 'tr', flag: 'tr', name: 'Türkçe', rtl: false },
  { code: 'te', flag: 'in', name: 'తెలుగు', rtl: false },
  { code: 'ta', flag: 'in', name: 'தமிழ்', rtl: false },
  { code: 'ur', flag: 'pk', name: 'اردو', rtl: true },
  { code: 'vi', flag: 'vn', name: 'Tiếng Việt', rtl: false },
];

// 默认语言（无已存语言时使用的语言）
export const DEFAULT_LANG = 'zh';

// 键缺失时的回退语言（与原版一致：回退英文，而非默认语言）
export const FALLBACK_LANG = 'en';

export function getLangDir(lang) {
  const l = LANGS.find((x) => x.code === lang);
  return l && l.rtl ? 'rtl' : 'ltr';
}

export function getLangMeta(lang) {
  return LANGS.find((x) => x.code === lang) || LANGS.find((x) => x.code === DEFAULT_LANG);
}

function lookup(dict, key) {
  return key.split('.').reduce((acc, k) => (acc == null ? acc : acc[k]), dict);
}

// 翻译：t(lang, 'home.playNow', { count: 3 })
export function t(lang, key, vars) {
  const dict = i18nData[lang] || i18nData[DEFAULT_LANG];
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
  const dict = i18nData[lang] || {};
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
