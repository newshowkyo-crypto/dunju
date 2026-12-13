'use strict';

/**
 * 字幕语言唯一口径（L38）。
 *
 * 字幕轨道的 language 统一存「内部语言代码」（en / zh / zht / es ...），
 * 与 frontend/lib/locale.js 的 LANGS 一一对应；同时保留标准 BCP47 标签用于
 * <track srcLang> 与后台展示。旧内部代码 zht 及常见地区别名可归一化。
 *
 * 本文件保持 CommonJS：api 路由、脚本与 node --test 用例直接 require；
 * 集合一致性由 tests/config/subtitle-languages.test.cjs 校验。
 */

// 顺序与 frontend/lib/locale.js 的 LANGS 完全一致，不得单独调整。
const SUBTITLE_LANGS = [
  { code: 'en', tag: 'en-US', name: 'English' },
  { code: 'zh', tag: 'zh-CN', name: '中文' },
  { code: 'zht', tag: 'zh-Hant', name: '繁體中文' },
  { code: 'ar', tag: 'ar-SA', name: 'العربية' },
  { code: 'bn', tag: 'bn-BD', name: 'বাংলা' },
  { code: 'fr', tag: 'fr-FR', name: 'Français' },
  { code: 'de', tag: 'de-DE', name: 'Deutsch' },
  { code: 'hi', tag: 'hi-IN', name: 'हिन्दी' },
  { code: 'it', tag: 'it-IT', name: 'Italiano' },
  { code: 'id', tag: 'id-ID', name: 'Indonesia' },
  { code: 'ja', tag: 'ja-JP', name: '日本語' },
  { code: 'ko', tag: 'ko-KR', name: '한국어' },
  { code: 'mr', tag: 'mr-IN', name: 'मराठी' },
  { code: 'pt', tag: 'pt-BR', name: 'Português' },
  { code: 'ru', tag: 'ru-RU', name: 'Русский' },
  { code: 'es', tag: 'es-MX', name: 'Español' },
  { code: 'sw', tag: 'sw-KE', name: 'Kiswahili' },
  { code: 'tr', tag: 'tr-TR', name: 'Türkçe' },
  { code: 'te', tag: 'te-IN', name: 'తెలుగు' },
  { code: 'ta', tag: 'ta-IN', name: 'தமிழ்' },
  { code: 'ur', tag: 'ur-PK', name: 'اردو' },
  { code: 'vi', tag: 'vi-VN', name: 'Tiếng Việt' },
];

const CODE_TO_LANG = new Map(SUBTITLE_LANGS.map((l) => [l.code, l]));
const TAG_TO_CODE = new Map(SUBTITLE_LANGS.map((l) => [l.tag.toLowerCase(), l.code]));

// 旧链接/别名：全部收敛到目录内 code（zht 是既有内部代码，保留兼容）
const ALIASES = new Map(
  Object.entries({
    zht: 'zht',
    'zh-tw': 'zht',
    'zh-hk': 'zht',
    'zh-mo': 'zht',
    'zh-hant': 'zht',
    'zh-sg': 'zh',
    'zh-my': 'zh',
    'zh-hans': 'zh',
    'pt-pt': 'pt',
    'en-gb': 'en',
  })
);

function normalizeSubtitleLanguage(input) {
  if (typeof input !== 'string') return null;
  const key = input.trim().toLowerCase();
  if (!key) return null;
  if (CODE_TO_LANG.has(key)) return key;
  if (TAG_TO_CODE.has(key)) return TAG_TO_CODE.get(key);
  if (ALIASES.has(key)) return ALIASES.get(key);
  return null;
}

function getSubtitleLanguage(code) {
  return CODE_TO_LANG.get(String(code || '').toLowerCase()) || null;
}

function subtitleLabel(code) {
  return getSubtitleLanguage(code)?.name || String(code || '');
}

module.exports = {
  SUBTITLE_LANGS,
  normalizeSubtitleLanguage,
  getSubtitleLanguage,
  subtitleLabel,
};
