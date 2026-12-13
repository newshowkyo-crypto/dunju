/** @type {import('next').NextConfig} */
require('../scripts/public-env.cjs').assertAllowedPublicVarNames();
const {
  getLocales,
  getDefaultLocale,
  getLegacyLocaleRedirects,
  getCredentialHeaderSources,
  CREDENTIAL_SECURITY_HEADERS,
} = require('./lib/locale');

const nextConfig = {
  reactStrictMode: true,
  // L33：标准区域标签路由（zh-CN / zh-Hant / es-MX / pt-BR ...）。
  // localeDetection=false：手选/浏览器偏好由 store 依「URL > 手选 > 浏览器 > 默认」解析并同步到 URL，
  // 避免与站内手选冲突；地区前缀缺失时保持默认语言无前缀。
  i18n: {
    locales: getLocales(),
    defaultLocale: getDefaultLocale(),
    localeDetection: false,
  },
  images: {
    unoptimized: true,
    remotePatterns: [
      { protocol: 'http', hostname: '127.0.0.1' },
      { protocol: 'http', hostname: '1.14.170.227' },
      { protocol: 'https', hostname: 'flagcdn.com' },
    ],
  },
  eslint: { ignoreDuringBuilds: true },
  // 旧链接前缀（内部代码 zht、地区变体 zh-tw/zh-hk/pt-pt 等）永久重定向到标准标签。
  async redirects() {
    return getLegacyLocaleRedirects();
  },
  // L95：邮件凭证页（默认语言 + 标准标签/旧别名前缀）禁止缓存、禁止 referrer、禁止收录。
  async headers() {
    return getCredentialHeaderSources().map((source) => ({
      source,
      headers: CREDENTIAL_SECURITY_HEADERS,
    }));
  },
};

module.exports = nextConfig;
