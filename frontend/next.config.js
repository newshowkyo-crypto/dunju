/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  images: {
    unoptimized: true,
    remotePatterns: [
      { protocol: 'http', hostname: '127.0.0.1' },
      { protocol: 'http', hostname: '1.14.170.227' },
      { protocol: 'https', hostname: 'flagcdn.com' },
    ],
  },
  eslint: { ignoreDuringBuilds: true },
};

module.exports = nextConfig;
