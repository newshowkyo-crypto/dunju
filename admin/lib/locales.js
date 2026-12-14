// 后台内容录入使用的标准区域标签（L36）。
// 必须与 api/lib/localized.js、frontend/lib/locale.js 保持集合一致，
// 由 tests/config/localized-catalog.test.cjs 校验。

export const LOCALE_TAGS = [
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
];

export const DEFAULT_LOCALE = 'zh-CN';

export const LOCALE_LABELS = {
  'en-US': 'English (US)',
  'zh-CN': '简体中文',
  'zh-Hant': '繁體中文',
  'ar-SA': 'العربية',
  'bn-BD': 'বাংলা',
  'fr-FR': 'Français',
  'de-DE': 'Deutsch',
  'hi-IN': 'हिन्दी',
  'it-IT': 'Italiano',
  'id-ID': 'Bahasa Indonesia',
  'ja-JP': '日本語',
  'ko-KR': '한국어',
  'mr-IN': 'मराठी',
  'pt-BR': 'Português (BR)',
  'ru-RU': 'Русский',
  'es-MX': 'Español (MX)',
  'sw-KE': 'Kiswahili',
  'tr-TR': 'Türkçe',
  'te-IN': 'తెలుగు',
  'ta-IN': 'தமிழ்',
  'ur-PK': 'اردو',
  'vi-VN': 'Tiếng Việt',
};

export default { LOCALE_TAGS, DEFAULT_LOCALE, LOCALE_LABELS };
