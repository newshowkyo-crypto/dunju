/** @type {import('next').nextConfig} */
require('../scripts/public-env.cjs').assertAllowedPublicVarNames();
// L95：与 H5 共用凭证页安全口径（frontend/lib/locale.js，仅构建期使用）
const {
  CREDENTIAL_PATHNAMES,
  CREDENTIAL_SECURITY_HEADERS,
} = require('../frontend/lib/locale');

const ADMIN_CREDENTIAL_SOURCES = CREDENTIAL_PATHNAMES.filter((p) => p === '/reset-password');

const nextConfig = {
  reactStrictMode: true,
  eslint: { ignoreDuringBuilds: true },
  // L95：后台重置页禁止缓存、禁止 referrer、禁止收录。
  async headers() {
    return ADMIN_CREDENTIAL_SOURCES.map((source) => ({
      source,
      headers: CREDENTIAL_SECURITY_HEADERS,
    }));
  },
};

module.exports = nextConfig;
