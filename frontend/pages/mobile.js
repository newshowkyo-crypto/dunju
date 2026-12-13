import React from 'react';
import { useApp } from '../lib/store';
import { useSiteBrand } from '../lib/brand';

// L41：下载链接必须来自正式配置（构建期公开变量，需在 scripts/public-env.cjs 白名单登记）；
// 未配置时两个按钮整体不渲染——预发布环境不得出现第三方演示 TestFlight/演示 APK 外链。
const APP_STORE_URL = process.env.NEXT_PUBLIC_APP_STORE_URL || '';
const GOOGLE_PLAY_URL = process.env.NEXT_PUBLIC_GOOGLE_PLAY_URL || '';

function CheckItem({ children }) {
  return (
    <div className="flex items-center gap-2">
      <svg className="w-5 h-5 text-white shrink-0" fill="none" viewBox="0 0 24 24" aria-hidden="true">
        <path stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" d="M20 6L9 17l-5-5" />
      </svg>
      <span className="text-sm sm:text-base text-white">{children}</span>
    </div>
  );
}

function AppStoreButton({ t, url }) {
  if (!url) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-block w-full sm:w-auto"
    >
      <span className="w-full sm:w-auto flex items-center justify-center gap-4 px-6 py-3 sm:px-8 sm:py-4 bg-black border border-pink-500/60 rounded-2xl hover:border-pink-500 transition-all shadow-[0px_4px_24px_rgba(136,0,76,0.4)]">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/assets/images/appStore.svg" alt="App Store" className="w-8 h-8" />
        <span className="text-left">
          <span className="block text-xs text-white/80">{t('profile.downloadOnThe')}</span>
          <span className="block text-xl font-semibold text-white">{t('profile.appStore')}</span>
        </span>
      </span>
    </a>
  );
}

function GooglePlayButton({ t, url }) {
  if (!url) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-block w-full sm:w-auto"
    >
      <span className="w-full sm:w-auto flex items-center justify-center gap-4 px-6 py-3 sm:px-8 sm:py-4 bg-black border border-purple-600/60 rounded-2xl hover:border-purple-500 transition-all shadow-[0px_4px_24px_rgba(172,30,196,0.4)]">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/assets/images/playStoree.svg" alt="Google Play" className="w-8 h-8" />
        <span className="text-left">
          <span className="block text-xs text-white/80 uppercase">{t('profile.getItOn')}</span>
          <span className="block text-xl font-semibold text-white">{t('profile.googlePlay')}</span>
        </span>
      </span>
    </a>
  );
}

// 复刻原版模块 9797（下载移动端 App）
export default function Mobile() {
  const { t, settings } = useApp();
  const { name: appName } = useSiteBrand(settings);
  return (
    <div className="relative min-h-screen bg-[#10011e] overflow-hidden">
      <div className="absolute inset-0 pointer-events-none">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/assets/images/download-bg-top.png"
          alt=""
          className="absolute hidden md:block top-0 left-0 w-full opacity-40"
        />
      </div>

      <div className="relative max-w-[1400px] mx-auto px-6 lg:px-12 py-16 lg:py-32">
        <div className="flex flex-col-reverse lg:grid lg:grid-cols-2 gap-16 items-center">
          <div className="flex flex-col items-center lg:items-start text-center lg:text-left space-y-6 lg:space-y-8">
            <h1 className="font-black leading-tight">
              <span className="block text-4xl sm:text-5xl lg:text-6xl bg-gradient-to-r from-[#fb7c61] to-[#fe3e9b] bg-clip-text text-transparent">
                {t('profile.experienceStories')}
              </span>
              <span className="block text-white text-4xl sm:text-5xl lg:text-6xl">
                {t('profile.onTheGo')}
              </span>
            </h1>
            <p className="text-base sm:text-lg lg:text-2xl text-white/80 max-w-xl">
              {t('profile.mobileDesc', { appName })}
            </p>

            <div className="flex flex-col sm:flex-row gap-4 w-full justify-center lg:justify-start">
              <AppStoreButton t={t} url={APP_STORE_URL} />
              <GooglePlayButton t={t} url={GOOGLE_PLAY_URL} />
            </div>

            <div className="pt-4 w-full">
              <p className="text-white/80 text-sm sm:text-base mb-4">{t('download.majorPlatforms')}</p>
              <div className="flex flex-col sm:flex-row gap-4 sm:gap-6 justify-center lg:justify-start items-center">
                <CheckItem>{t('profile.freeDownload')}</CheckItem>
                <CheckItem>{t('profile.regularUpdates')}</CheckItem>
                <CheckItem>{t('profile.support')}</CheckItem>
              </div>
            </div>
          </div>

          <div className="flex justify-center items-center w-full mt-12 lg:mt-0">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/assets/images/phoneMockup.png"
              alt="LumeDrama App Preview"
              className="w-full max-w-2xl drop-shadow-2xl"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
