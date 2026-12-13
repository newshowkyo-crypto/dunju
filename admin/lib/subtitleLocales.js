// 后台字幕语言目录（L38）。
// 必须与 api/lib/subtitle-languages.js、frontend/lib/locale.js 的 LANGS
// 保持 code/tag/顺序一致，由 tests/config/subtitle-languages.test.cjs 校验。

export const SUBTITLE_LOCALES = [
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

// 状态选项与 api/lib/subtitles.js 的 TRACK_STATUSES 对应（不含 none，录入时不用）
export const SUBTITLE_STATUS_OPTIONS = ['done', 'processing', 'failed'];

export default { SUBTITLE_LOCALES, SUBTITLE_STATUS_OPTIONS };
