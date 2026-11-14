import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import Link from 'next/link';
import { useApp } from '../../lib/store';
import { useUI } from '../../lib/ui';
import {
  assetUrl,
  episodeHref,
  fetchVideosForSeries,
  deductCoinForVideoView,
  viewAdToUnlockVideo,
  setAutoUnlock as unlockEpisodesAuto,
  likeVideo,
  addToList,
  reportWatchProgress,
} from '../../lib/api';
import { addWatchHistory } from '../../lib/watchHistory';
import { srtToVtt } from '../../lib/subtitle';
import { canShowAd, isGptMode, preloadAd, showAd, cleanupAd } from '../../lib/ad';

// 复刻原版模块 4236（剧集播放页 / watch）
// 原版路由：/episodes/[slug] 与 /watch 共用本组件

// ===== slug 解析（原版模块 2921） =====
function parseId(slug) {
  if (!slug) return null;
  const m = String(slug).match(/([a-f0-9]{24})$/i);
  return m ? m[1] : null;
}
function parseEpisodeNumber(slug) {
  if (!slug) return 1;
  const m = String(slug).match(/^episode-(\d+)-/i);
  return m ? parseInt(m[1], 10) : 1;
}
function autoUnlockKey(seriesId) {
  return `LumeDrama_auto_unlock_${seriesId}`;
}

// ===== 图标（原版内联 SVG / 图片） =====
function BackIcon({ className = 'w-5 h-5' }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
    </svg>
  );
}
function LikeIcon({ filled, className = 'w-6 h-6' }) {
  return <img src={assetUrl(filled ? '/assets/images/likeFill.png' : '/assets/images/like.png')} alt="" className={className} />;
}
function ListIcon({ added, className = 'w-6 h-6' }) {
  return <img src={assetUrl(added ? '/assets/images/unfav.png' : '/assets/images/fav.png')} alt="" className={className} />;
}
function EpisodeIcon({ active, className = 'w-6 h-6' }) {
  return <img src={assetUrl(active ? '/assets/images/epiFill.png' : '/assets/images/epiList.png')} alt="" className={className} />;
}
function LockIcon({ className = 'w-4 h-4' }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
    </svg>
  );
}
function CoinIcon({ className = 'w-5 h-5' }) {
  return (
    <img
      src={assetUrl('/assets/images/coin.png')}
      alt=""
      className={className}
      onError={(e) => {
        e.currentTarget.src = assetUrl('/assets/images/coin.svg');
      }}
    />
  );
}
function ShareIcon({ className = 'w-6 h-6' }) {
  return <img src={assetUrl('/assets/images/share.png')} alt="" className={className} />;
}
function CloseIcon({ className = 'w-6 h-6' }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
    </svg>
  );
}
function ChevronUp({ className = 'w-5 h-5' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M18 15l-6-6-6 6" />
    </svg>
  );
}
function ChevronDown({ className = 'w-5 h-5' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M6 9l6 6 6-6" />
    </svg>
  );
}
function ActiveEpisodeIcon({ className = 'w-4 h-4' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor">
      <rect x="4" y="10" width="3" height="8" rx="1" />
      <rect x="10" y="6" width="3" height="12" rx="1" />
      <rect x="16" y="8" width="3" height="10" rx="1" />
    </svg>
  );
}

// ===== 剧集芯片（原版 y） =====
function EpisodeChip({ episode, active, locked, onClick }) {
  return (
    <button type="button" onClick={onClick} className={`episode-chip ${active ? 'episode-chip-active' : ''}`}>
      {active ? (
        <ActiveEpisodeIcon />
      ) : (
        <>
          {locked && <LockIcon className="w-3.5 h-3.5 mr-1 opacity-80" />}
          {episode.episodeNumber}
        </>
      )}
    </button>
  );
}

// ===== 桌面端剧集侧栏（原版 E） =====
function EpisodeSidebar({ series, videos, current, currentIndex, onSelectEpisode, onLike, onShare }) {
  const { t } = useApp();
  const [rangeStart, setRangeStart] = useState(0);
  const ranges = useMemo(() => {
    const out = [];
    for (let i = 0; i < videos.length; i += 30) {
      out.push({ start: i, end: Math.min(i + 30 - 1, videos.length - 1) });
    }
    return out;
  }, [videos.length]);
  const pageVideos = videos.slice(rangeStart, rangeStart + 30);

  useEffect(() => {
    setRangeStart(30 * Math.floor(currentIndex / 30));
  }, [currentIndex]);

  const seriesName = series?.movieSeriesName || '';
  const currentEp = current?.episodeNumber ?? 1;

  return (
    <aside className="hidden lg:flex lg:w-[400px] xl:w-[440px] shrink-0 h-full flex-col bg-[#0b0b0b] border-l border-white/10">
      <div className="flex-1 overflow-y-auto main-scrollbar">
        <div className="px-5 pt-5 pb-2 flex items-center gap-1.5 text-xs text-white/40 min-w-0">
          <Link href="/" className="hover:text-white/70 shrink-0">
            {t('episode.breadcrumbHome')}
          </Link>
          <span className="shrink-0">/</span>
          <span className="truncate capitalize">{seriesName}</span>
          <span className="shrink-0">/</span>
          <span className="shrink-0">
            {t('episode.label')} {currentEp}
          </span>
        </div>

        <div className="px-5 pb-4">
          <h1 className="text-lg xl:text-xl font-bold text-white capitalize leading-snug">
            {t('episode.epTitle', { ep: currentEp, title: seriesName })}
          </h1>
          <div className="flex items-center gap-5 mt-3">
            <button
              type="button"
              onClick={onLike}
              className="flex items-center gap-1.5 text-white/70 hover:text-white transition"
            >
              <LikeIcon filled={current?.isLike} className="w-5 h-5" />
              <span className="text-sm">{current?.totalLikes || 0}</span>
            </button>
            <button
              type="button"
              onClick={onShare}
              className="flex items-center gap-1.5 text-white/70 hover:text-white transition"
            >
              <ShareIcon className="w-5 h-5" />
              <span className="text-sm">{t('episode.share')}</span>
            </button>
          </div>
        </div>

        <div className="px-5 pb-5 border-b border-white/10">
          <h2 className="text-sm font-semibold text-white mb-2 capitalize">
            {t('episode.synopsis')} {seriesName}
          </h2>
          <p className="text-sm text-white/55 leading-relaxed line-clamp-6">
            {series?.movieSeriesDescription || t('episode.watchOnApp', { appName: t('appName') })}
          </p>
        </div>

        <div className="px-5 pt-5 pb-8">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold text-white capitalize">
              {t('episode.episodeList')} {seriesName}
            </h2>
            <span className="text-xs text-white/40">
              {t('episode.epProgress', { current: currentEp, total: videos.length })}
            </span>
          </div>

          {ranges.length > 1 && (
            <div className="flex items-center gap-4 mb-4 border-b border-white/10 pb-2">
              {ranges.map((r) => {
                const startEp = videos[r.start]?.episodeNumber ?? r.start + 1;
                const endEp = videos[r.end]?.episodeNumber ?? r.end + 1;
                const active = rangeStart === r.start;
                return (
                  <button
                    key={r.start}
                    type="button"
                    onClick={() => setRangeStart(r.start)}
                    className={`text-sm pb-1 transition relative ${
                      active ? 'text-white font-medium' : 'text-white/40 hover:text-white/70'
                    }`}
                  >
                    {t('episode.episodeRange', { start: startEp, end: endEp })}
                    {active && <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-demo-pink rounded-full" />}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => setRangeStart(0)}
                className="ml-auto text-xs text-white/40 hover:text-white/70"
              >
                {t('episode.viewAllEpisodes')} &gt;
              </button>
            </div>
          )}

          <div className="flex flex-wrap gap-2.5">
            {pageVideos.map((ep, i) => {
              const idx = rangeStart + i;
              return (
                <EpisodeChip
                  key={ep._id}
                  episode={ep}
                  active={idx === currentIndex}
                  locked={ep.isLocked}
                  onClick={() => onSelectEpisode(idx)}
                />
              );
            })}
          </div>
        </div>
      </div>
    </aside>
  );
}

// ===== 解锁弹窗（原版 _） =====
function UnlockModal({
  open,
  onClose,
  series,
  current,
  coinBalance,
  unlocking,
  watchingAd,
  message,
  onUnlock,
  onWatchAd,
  onTopUp,
  autoUnlock,
  onToggleAutoUnlock,
  adWatchCount = 0,
  maxAdCount = 0,
  needsVip = false,
  onJoinVip,
}) {
  const { t } = useApp();
  if (!open || !current) return null;
  const adLimitReached = maxAdCount > 0 && adWatchCount >= maxAdCount;

  return (
    <div className="fixed inset-0 z-[60] flex justify-center items-center bg-black/50 p-4">
      <div className="max-w-[670px] w-full lg:w-[970px] bg-[#222222] rounded-[20px] relative overflow-hidden">
        <button
          type="button"
          onClick={onClose}
          className="absolute top-8 right-10 z-10 text-white/70 hover:text-white cursor-pointer"
        >
          <CloseIcon />
        </button>

        <div
          className="px-6 pt-8 pb-6 episode-unlock-bg"
          style={{
            backgroundImage: `url(${assetUrl('/assets/images/unlockBg.png')}), linear-gradient(180deg, rgba(23,10,10,0.95) 0%, #222222 100%)`,
            backgroundSize: 'cover',
            backgroundPosition: 'center',
          }}
        >
          <h3 className="text-white text-[1.7rem] font-semibold text-center mb-1">
            {needsVip ? t('episode.vipRequiredTitle') : t('episode.unlockTitle')}
          </h3>
          <p className="text-center text-sm text-white/70 mb-6">
            {needsVip ? t('episode.vipRequiredMessage') : t('episode.unlockSubtitle')}
          </p>

          <div className="flex gap-4 mb-5">
            <img
              src={assetUrl(current.videoImage || series?.movieSeriesThumbnail)}
              alt=""
              className="w-[70px] h-[95px] rounded-lg object-cover shrink-0"
            />
            <div className="flex-1 min-w-0">
              <p className="text-white font-medium capitalize line-clamp-2">{series?.movieSeriesName}</p>
              <p className="text-xs text-white/60 mt-1">
                {t('episode.label')} {current.episodeNumber}
              </p>
              {!needsVip && (
                <p className="text-demo-pink text-base font-semibold mt-2">
                  {t('episode.unlockAt', { coins: current.coin })}
                </p>
              )}
            </div>
          </div>

          {!needsVip && (
            <div className="flex justify-between items-center text-sm mb-4 px-1">
              <span className="text-white/70 flex items-center gap-2">
                <CoinIcon className="w-5 h-5" />
                {t('episode.coinBalance')}:
              </span>
              <span className="text-white font-semibold">{coinBalance}</span>
            </div>
          )}

          {message && <p className="text-red-400 text-sm text-center mb-3">{message}</p>}

          {needsVip ? (
            <button
              type="button"
              onClick={onJoinVip}
              className="w-full py-3.5 rounded-lg font-semibold btn-demo"
            >
              {t('episode.vipRequiredCta')}
            </button>
          ) : (
            <>
              {(maxAdCount > 0 || adWatchCount > 0) && (
                <button
                  type="button"
                  onClick={onWatchAd}
                  disabled={unlocking || watchingAd || adLimitReached}
                  className={`w-full py-3.5 rounded-lg font-semibold mb-3 flex flex-col items-center gap-0.5 disabled:opacity-50 ${
                    adLimitReached ? 'bg-white/20 text-white/60' : 'btn-demo'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <path d="M18 4l2 4h-3l-2-4h-2l2 4h-3l-2-4H8l2 4H7L5 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V4h-4z" />
                    </svg>
                    {t(watchingAd ? 'rewards.watching' : 'episode.watchAdToUnlock')}
                  </span>
                  {maxAdCount > 0 && (
                    <span className="text-xs font-normal opacity-90">
                      {t('episode.watchedToday')} ({adWatchCount}/{maxAdCount})
                    </span>
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={onUnlock}
                disabled={unlocking || watchingAd}
                className="w-full py-3.5 rounded-lg font-bold border border-white/20 text-white hover:bg-white/5 disabled:opacity-60 flex items-center justify-center gap-2"
              >
                <LockIcon className="w-4 h-4" />
                {t(unlocking ? 'episode.unlocking' : 'episode.watchWithCoin', { coins: current.coin })}
              </button>

              <button
                type="button"
                onClick={onTopUp}
                className="w-full text-center text-sm text-white/70 mt-4 hover:text-white"
              >
                {t('episode.topUpBonus')}
              </button>
            </>
          )}

          <button
            type="button"
            onClick={onToggleAutoUnlock}
            className="mt-6 mx-auto flex items-center gap-2 px-4 py-2 rounded-md bg-white/10 hover:bg-white/15 transition"
          >
            <span
              className={`w-[18px] h-[18px] rounded-full border-2 flex items-center justify-center ${
                autoUnlock ? 'border-demo-pink bg-demo-pink/20' : 'border-white/50'
              }`}
            >
              {autoUnlock && <span className="w-2 h-2 rounded-full bg-demo-pink" />}
            </span>
            <span className="text-sm text-white font-medium">{t('episode.autoUnlockNext')}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

// ===== 移动端剧集面板（原版 L） =====
function MobileEpisodeSheet({ open, onClose, videos, currentIndex, onSelectEpisode }) {
  const { t } = useApp();
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 bg-black/70 lg:hidden flex items-end">
      <div className="w-full bg-demo-panel rounded-t-2xl max-h-[75vh] flex flex-col">
        <div className="px-5 pt-6 pb-3 flex justify-between items-center border-b border-white/10">
          <h3 className="text-xl font-bold text-white">{t('episode.allEpisodes')}</h3>
          <button type="button" onClick={onClose} className="text-white/60">
            <CloseIcon />
          </button>
        </div>
        <div className="p-5 overflow-y-auto main-scrollbar">
          <div className="grid grid-cols-4 gap-3">
            {videos.map((ep, i) => (
              <button
                key={ep._id}
                type="button"
                onClick={() => onSelectEpisode(i)}
                className={`py-3 rounded-lg text-sm font-medium flex items-center justify-center gap-1 ${
                  i === currentIndex
                    ? 'bg-demo-pink text-white'
                    : ep.isLocked
                    ? 'bg-demo-chip text-white/50'
                    : 'bg-white/10 text-white'
                }`}
              >
                {ep.isLocked && <LockIcon className="w-3 h-3" />}
                {ep.episodeNumber}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

// ===== 广告倒计时（原版模块 4080） =====
function AdCountdown({ open, seconds = 3 }) {
  const { t } = useApp();
  const [left, setLeft] = useState(seconds);
  useEffect(() => {
    if (!open) return;
    setLeft(seconds);
    const timer = setInterval(() => {
      setLeft((v) => (v <= 1 ? (clearInterval(timer), 0) : v - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [open, seconds]);

  if (!open || canShowAd()) return null;
  return (
    <div className="fixed inset-0 z-[80] bg-black/90 flex flex-col items-center justify-center px-6">
      <div className="w-full max-w-sm rounded-2xl border border-white/10 bg-[#1a1a1a] p-8 text-center">
        <p className="text-lg font-bold mb-2">{t('rewards.watchAd')}</p>
        <p className="text-white/50 text-sm mb-6">{t(isGptMode() ? 'rewards.watching' : 'rewards.simulatedAd')}</p>
        {!isGptMode() && (
          <div className="w-16 h-16 mx-auto rounded-full border-4 border-demo-pink border-t-transparent animate-spin mb-4" />
        )}
        {!isGptMode() && <p className="text-demo-pink text-2xl font-bold">{left > 0 ? left : '✓'}</p>}
      </div>
    </div>
  );
}

// ===== 播放视图（原版 S） =====
function EpisodePlayerView({
  series,
  videos,
  current,
  currentIndex,
  loading,
  userInfo,
  user,
  videoRef,
  onTouchStart,
  onTouchEnd,
  onLike,
  onToggleList,
  onShowEpisodes,
  onShowUnlock,
  onShare,
  onSelectEpisode,
  showMobileSheet,
  onCloseMobileSheet,
  showUnlockModal,
  onCloseUnlockModal,
  unlocking,
  watchingAd,
  unlockMessage,
  onUnlock,
  onWatchAd,
  onTopUp,
  autoUnlock,
  onToggleAutoUnlock,
  adWatchCount,
  maxAdCount,
  needsVip = false,
  onJoinVip,
}) {
  const { t, locale } = useApp();
  const coinBalance = userInfo?.coin ?? user?.coin ?? 0;

  const subtitleUrls = current?.subtitleUrls || {};
  const availableLangs = Object.keys(subtitleUrls).filter((k) => subtitleUrls[k]);
  const subtitleLang = availableLangs.includes(locale)
    ? locale
    : availableLangs.includes('zh')
    ? 'zh'
    : availableLangs.includes('en')
    ? 'en'
    : availableLangs[0] || null;
  const subtitleUrl = subtitleLang ? subtitleUrls[subtitleLang] : null;

  const [subBlob, setSubBlob] = useState(null);
  useEffect(() => {
    if (!subtitleUrl) {
      setSubBlob(null);
      return undefined;
    }
    let alive = true;
    let blob = null;
    fetch(assetUrl(subtitleUrl))
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`subtitle fetch ${r.status}`))))
      .then((text) => {
        if (!alive) return;
        blob = URL.createObjectURL(new Blob([srtToVtt(text)], { type: 'text/vtt' }));
        setSubBlob(blob);
      })
      .catch((e) => {
        console.log('[subtitle] load failed:', e?.message);
        if (alive) setSubBlob(null);
      });
    return () => {
      alive = false;
      if (blob) URL.revokeObjectURL(blob);
    };
  }, [subtitleUrl]);

  const touchStart = useRef(null);
  const lastToggle = useRef(0);
  const [controlsVisible, setControlsVisible] = useState(true);
  const hideTimer = useRef(null);

  const showControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setControlsVisible(false), 3000);
  }, []);

  useEffect(() => () => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
  }, []);

  const togglePlay = useCallback(() => {
    const v = videoRef?.current;
    if (!v) return;
    if (v.paused) {
      v.play()?.catch((e) => console.log('[video] play() rejected:', e?.name, e?.message));
    } else {
      v.pause();
    }
  }, [videoRef]);

  return (
    <div className="w-full h-full bg-black flex flex-col lg:flex-row overflow-hidden">
      <div className="flex-1 relative flex items-center justify-center bg-black min-h-0 min-w-0">
        <div
          className="relative h-full w-full max-w-[480px] mx-auto lg:max-h-full lg:aspect-[9/16] lg:w-auto lg:h-full"
          onTouchStart={onTouchStart}
          onTouchEnd={onTouchEnd}
        >
          {loading && (
            <div className="absolute inset-0 flex items-center justify-center z-30">
              <div className="w-10 h-10 border-2 border-demo-pink border-t-transparent rounded-full animate-spin" />
            </div>
          )}

          {!loading && current && (
            <>
              <div className="absolute inset-0 flex justify-center items-center bg-black">
                {current.isLocked ? (
                  <img
                    src={assetUrl(current.videoImage || series?.movieSeriesThumbnail)}
                    alt=""
                    className="w-full h-full object-cover opacity-60"
                  />
                ) : (
                  <video
                    ref={videoRef}
                    crossOrigin="anonymous"
                    src={assetUrl(current.videoUrl)}
                    className="w-full h-full object-contain lg:object-cover"
                    controls
                    playsInline
                    autoPlay
                    onPlay={showControls}
                    onPause={() => {
                      if (hideTimer.current) clearTimeout(hideTimer.current);
                      setControlsVisible(true);
                    }}
                    onTouchStart={(e) => {
                      showControls();
                      const touch = e.changedTouches[0];
                      touchStart.current = { x: touch.clientX, y: touch.clientY, time: Date.now() };
                    }}
                    onTouchEnd={(e) => {
                      const start = touchStart.current;
                      if (!start) return;
                      const touch = e.changedTouches[0];
                      const dt = Date.now() - start.time;
                      const dist = Math.hypot(touch.clientX - start.x, touch.clientY - start.y);
                      const rect = e.currentTarget.getBoundingClientRect();
                      const inControlZone = touch.clientY - rect.top > rect.height - 70;
                      if (dt < 350 && dist < 12 && !inControlZone) {
                        lastToggle.current = Date.now();
                        togglePlay();
                      }
                    }}
                    onClick={() => {
                      if (Date.now() - lastToggle.current < 600) return;
                      togglePlay();
                    }}
                  >
                    {subBlob && (
                      <track
                        kind="subtitles"
                        src={subBlob}
                        srcLang={subtitleLang}
                        default
                        key={`${current._id}-${subtitleLang}`}
                      />
                    )}
                  </video>
                )}
              </div>

              {(current.isLocked || needsVip) && (
                <div
                  className="absolute inset-0 z-20 flex items-center justify-center"
                  style={{ background: '#170A0AE0' }}
                >
                  <div className="text-center px-8">
                    <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-black/40 flex items-center justify-center">
                      <LockIcon className="w-8 h-8 text-white" />
                    </div>
                    <p className="text-white font-semibold text-lg mb-2">
                      {needsVip
                        ? t('episode.vipRequiredTitle')
                        : t('episode.lockedMessage', { ep: current.episodeNumber })}
                    </p>
                    <p className="text-white/70 text-sm mb-6">
                      {needsVip
                        ? t('episode.vipRequiredMessage')
                        : t('episode.coinsToUnlock', { coins: current.coin })}
                    </p>
                    <button
                      type="button"
                      onClick={needsVip ? onJoinVip : onShowUnlock}
                      className="btn-demo px-8 py-3"
                    >
                      {needsVip ? t('episode.vipRequiredCta') : t('episode.unlockNow')}
                    </button>
                  </div>
                </div>
              )}

              <Link
                href="/"
                className="hidden lg:flex absolute top-3 left-3 z-30 w-9 h-9 rounded-full bg-black/50 items-center justify-center text-white/80 hover:text-white hover:bg-black/70 transition"
              >
                <BackIcon className="w-5 h-5" />
              </Link>

              <div className="lg:hidden absolute top-0 inset-x-0 z-30 px-4 pt-4 pb-8 flex items-center justify-between bg-gradient-to-b from-black/80 to-transparent">
                <Link href="/" className="episode-action-btn !p-2">
                  <BackIcon />
                </Link>
                <span className="text-sm font-medium truncate max-w-[45%] capitalize">
                  {series?.movieSeriesName}
                </span>
                <Link
                  href="/account/wallet"
                  className="flex items-center gap-1 text-sm bg-black/50 px-3 py-1.5 rounded-full"
                >
                  <CoinIcon className="w-4 h-4" />
                  {coinBalance}
                </Link>
              </div>

              <div className="lg:hidden absolute right-3 bottom-[20%] flex flex-col gap-4 z-30">
                <button
                  type="button"
                  onClick={onLike}
                  className="episode-action-btn flex flex-col items-center !p-[12px] gap-0.5"
                >
                  <LikeIcon filled={current.isLike} className="w-6 h-6" />
                  <span className="text-[10px] text-white/80">{current.totalLikes || 0}</span>
                </button>
                <button type="button" onClick={onToggleList} className="episode-action-btn !p-[12px]">
                  <ListIcon added={series?.isAddedList} className="w-6 h-6" />
                </button>
                <button type="button" onClick={onShowEpisodes} className="episode-action-btn !p-[12px]">
                  <EpisodeIcon className="w-6 h-6" />
                </button>
                <button type="button" onClick={onShare} className="episode-action-btn !p-[12px]">
                  <ShareIcon className="w-6 h-6" />
                </button>
              </div>

              <div
                className={`lg:hidden absolute bottom-14 inset-x-0 z-30 px-4 pb-2 pt-10 bg-gradient-to-t from-black via-black/80 to-transparent transition-opacity duration-300 ${
                  controlsVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'
                }`}
              >
                <div className="flex items-center justify-between mb-3">
                  <p className="text-white font-medium text-sm">
                    {t('episode.epProgress', { current: current.episodeNumber, total: videos.length })}
                  </p>
                  <button
                    type="button"
                    onClick={onShowEpisodes}
                    className="text-demo-pink text-sm font-medium"
                  >
                    {t('episode.allEpisodesMobile')}
                  </button>
                </div>
                <div className="flex gap-2 overflow-x-auto main-scrollbar pb-1">
                  {videos.slice(Math.max(0, currentIndex - 2), currentIndex + 5).map((ep, i) => {
                    const idx = Math.max(0, currentIndex - 2) + i;
                    return (
                      <button
                        key={ep._id}
                        type="button"
                        onClick={() => onSelectEpisode(idx)}
                        className={`shrink-0 px-4 py-2 rounded-lg text-sm font-medium flex items-center justify-center gap-1 ${
                          idx === currentIndex ? 'bg-demo-pink text-white' : 'bg-demo-action text-white/70'
                        }`}
                      >
                        {ep.isLocked && <LockIcon className="w-3 h-3 opacity-80" />}
                        {ep.episodeNumber}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          {!loading && !current && (
            <div className="absolute inset-0 flex items-center justify-center text-white/50">
              {t('episode.noEpisodes')}
            </div>
          )}
        </div>
      </div>

      <div className="hidden lg:flex flex-col gap-2 items-center justify-center shrink-0 px-2">
        <button
          type="button"
          onClick={() => onSelectEpisode(currentIndex - 1)}
          disabled={currentIndex <= 0}
          className="w-10 h-10 rounded-full bg-white/10 border border-white/10 flex items-center justify-center text-white/70 hover:bg-white/15 hover:text-white disabled:opacity-30 disabled:cursor-not-allowed transition"
          aria-label="Previous episode"
        >
          <ChevronUp />
        </button>
        <button
          type="button"
          onClick={() => onSelectEpisode(currentIndex + 1)}
          disabled={currentIndex >= videos.length - 1}
          className="w-10 h-10 rounded-full bg-white/10 border border-white/10 flex items-center justify-center text-white/70 hover:bg-white/15 hover:text-white disabled:opacity-30 disabled:cursor-not-allowed transition"
          aria-label="Next episode"
        >
          <ChevronDown />
        </button>
      </div>

      <EpisodeSidebar
        series={series}
        videos={videos}
        current={current}
        currentIndex={currentIndex}
        onSelectEpisode={onSelectEpisode}
        onLike={onLike}
        onShare={onShare}
      />

      <MobileEpisodeSheet
        open={showMobileSheet}
        onClose={onCloseMobileSheet}
        videos={videos}
        currentIndex={currentIndex}
        onSelectEpisode={onSelectEpisode}
      />

      <UnlockModal
        open={showUnlockModal}
        onClose={onCloseUnlockModal}
        series={series}
        current={current}
        coinBalance={coinBalance}
        unlocking={unlocking}
        watchingAd={watchingAd}
        message={unlockMessage}
        onUnlock={onUnlock}
        onWatchAd={onWatchAd}
        onTopUp={onTopUp}
        autoUnlock={autoUnlock}
        onToggleAutoUnlock={onToggleAutoUnlock}
        adWatchCount={adWatchCount}
        maxAdCount={maxAdCount}
        needsVip={needsVip}
        onJoinVip={onJoinVip}
      />
    </div>
  );
}

// ===== 页面（原版 B） =====
export default function EpisodePage() {
  const router = useRouter();
  const { t, user, isAuth } = useApp();
  const { openLogin } = useUI();
  const { push, replace } = router;
  const slug = router.query?.slug || router.query?.s || '';
  const seriesId = parseId(slug);

  const videoRef = useRef(null);
  const containerTouchY = useRef(0);
  const preloadedFor = useRef(null);

  const [series, setSeries] = useState(null);
  const [userInfo, setUserInfo] = useState({ coin: 0, episodeUnlockAds: 0 });
  const [maxAdCount, setMaxAdCount] = useState(0);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [unlocking, setUnlocking] = useState(false);
  const [watchingAd, setWatchingAd] = useState(false);
  const [showAdCountdown, setShowAdCountdown] = useState(false);
  const [showMobileSheet, setShowMobileSheet] = useState(false);
  const [showUnlockModal, setShowUnlockModal] = useState(false);
  const [autoUnlock, setAutoUnlock] = useState(false);
  const [unlockMessage, setUnlockMessage] = useState('');

  const videos = series?.videos || [];
  const current = videos[currentIndex];
  // 线上原版实测（2026-11-14，模块 236）：eo = series.vipUnlock && !(userInfo.isVip || user.isVip)。
  // 命中时播放区浮层与解锁弹窗都切换为「会员专属」文案，且点集号不切集。
  const vipGated = !!series?.vipUnlock && !(userInfo?.isVip || user?.isVip);

  useEffect(() => {
    if (seriesId) {
      setAutoUnlock(localStorage.getItem(autoUnlockKey(seriesId)) === 'true');
    }
  }, [seriesId]);

  const loadVideos = useCallback(async () => {
    if (!seriesId) return;
    setLoading(true);
    try {
      const res = await fetchVideosForSeries(seriesId, user?._id);
      if (res?.status && res?.data) {
        setSeries(res.data);
        if (res.userInfo) setUserInfo(res.userInfo);
        setMaxAdCount(res.data?.movieSeriesMaxAdsForFreeView || res.movieSeriesMaxAdsForFreeView || 0);
        const ep = parseEpisodeNumber(slug);
        const idx = res.data?.videos?.findIndex((v) => v.episodeNumber === ep);
        setCurrentIndex(idx >= 0 ? idx : 0);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  }, [seriesId, user?._id, slug]);

  useEffect(() => {
    if (seriesId) loadVideos();
  }, [seriesId, loadVideos]);

  // 视频加载 / 自动播放
  useEffect(() => {
    const v = videoRef.current;
    if (v && current?.videoUrl && !current?.isLocked) {
      v.load();
      v.play().catch(() => {});
    }
  }, [current?._id, current?.videoUrl, current?.isLocked]);

  // 本地观看历史
  useEffect(() => {
    if (series && current && !current.isLocked) {
      addWatchHistory({
        movieSeriesId: seriesId,
        name: series.movieSeriesName,
        thumbnail: series.movieSeriesThumbnail,
        currentEpisode: current.episodeNumber,
        totalEpisodes: videos.length,
      });
    }
  }, [series, current, seriesId, videos.length]);

  // 上报观看进度（每 10 秒）
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !user?._id || !current?._id || current?.isLocked) return undefined;
    let last = 0;
    const onTime = () => {
      const now = Math.floor(v.currentTime);
      if (now > 0 && now - last >= 10) {
        last = now;
        reportWatchProgress(user._id, current._id, now).catch(() => {});
      }
    };
    v.addEventListener('timeupdate', onTime);
    return () => v.removeEventListener('timeupdate', onTime);
  }, [current?._id, current?.isLocked, user?._id]);

  // 锁定集：预加载广告
  useEffect(() => {
    if (current?.isLocked) {
      preloadAd();
      preloadedFor.current = current._id;
    }
  }, [current?._id, current?.isLocked]);

  // 解锁弹窗打开时预加载
  useEffect(() => {
    if (showUnlockModal) preloadAd();
  }, [showUnlockModal]);

  // 下一集锁定时，播放到 80% 预加载广告
  useEffect(() => {
    const v = videoRef.current;
    if (!v || current?.isLocked) return undefined;
    const next = videos[currentIndex + 1];
    if (!next?.isLocked) return undefined;
    const onTime = () => {
      const dur = v.duration || 0;
      if (dur && !(v.currentTime / dur < 0.8) && preloadedFor.current !== next._id) {
        preloadedFor.current = next._id;
        preloadAd();
      }
    };
    v.addEventListener('timeupdate', onTime);
    return () => v.removeEventListener('timeupdate', onTime);
  }, [current?._id, current?.isLocked, currentIndex, videos, loading]);

  // 卸载清理广告实例
  useEffect(() => () => cleanupAd(), []);

  // 扣币（原版 ei）
  const deductCoin = useCallback(
    async (videoId) => {
      const res = await deductCoinForVideoView({ shortVideoId: videoId });
      if (res?.status) {
        setUserInfo((prev) => ({ ...prev, coin: res.userCoin ?? prev.coin }));
        return true;
      }
      setUnlockMessage(res?.message || t('episode.unlockFailed'));
      if (res?.message?.toLowerCase().includes('insufficient')) {
        setTimeout(() => push('/account/wallet'), 1500);
      }
      return false;
    },
    [push, t]
  );

  // 金币解锁（原版 eo）
  const unlockWithCoin = useCallback(async () => {
    if (!isAuth) {
      openLogin(window.location.pathname + window.location.search);
      return;
    }
    if (!current) return;
    setUnlocking(true);
    setUnlockMessage('');
    try {
      if (await deductCoin(current._id)) {
        setAutoUnlock(false);
        await loadVideos();
      }
    } catch (e) {
      setUnlockMessage(e?.response?.data?.message || t('episode.unlockFailed'));
    } finally {
      setUnlocking(false);
    }
  }, [isAuth, openLogin, current, deductCoin, loadVideos, t]);

  // 看广告解锁（原版 es）
  const unlockWithAd = useCallback(async () => {
    if (!isAuth) {
      openLogin(window.location.pathname + window.location.search);
      return;
    }
    if (!current || !seriesId) return;
    const watched = userInfo.episodeUnlockAds ?? 0;
    if (maxAdCount > 0 && watched >= maxAdCount) {
      setUnlockMessage(t('episode.adLimitReached'));
      return;
    }
    setWatchingAd(true);
    setUnlockMessage('');
    if (!canShowAd()) setShowAdCountdown(true);
    try {
      await showAd({ simulateSeconds: 3 });
      const res = await viewAdToUnlockVideo({ shortVideoId: current._id });
      if (res?.status) {
        setAutoUnlock(false);
        await loadVideos();
        preloadAd();
      } else {
        setUnlockMessage(res?.message || t('episode.unlockFailed'));
      }
    } catch (e) {
      const msg = e?.message || '';
      if (msg === 'ad_closed') setUnlockMessage(t('episode.adClosed'));
      else if (['no_ad_unit', 'gpt_load_failed', 'ad_empty', 'ad_show_failed'].includes(msg))
        setUnlockMessage(t('episode.adLoadFailed'));
      else setUnlockMessage(e?.response?.data?.message || t('episode.unlockFailed'));
      preloadAd();
    } finally {
      setShowAdCountdown(false);
      setWatchingAd(false);
    }
  }, [isAuth, openLogin, current, seriesId, userInfo.episodeUnlockAds, maxAdCount, t, loadVideos]);

  // 自动解锁开关（原版 el）
  const toggleAutoUnlock = useCallback(async () => {
    const next = !autoUnlock;
    setAutoUnlock(next);
    if (seriesId) localStorage.setItem(autoUnlockKey(seriesId), String(next));
    if (isAuth && current && seriesId) {
      try {
        await unlockEpisodesAuto(user._id, seriesId, current._id, next);
      } catch (e) {
        console.error('Auto unlock toggle failed:', e);
      }
    }
  }, [autoUnlock, isAuth, current, seriesId, user?._id]);

  // 点赞（原版 er）
  const handleLike = useCallback(async () => {
    if (!isAuth) {
      openLogin(window.location.pathname + window.location.search);
      return;
    }
    try {
      await likeVideo(user._id, current._id);
      await loadVideos();
    } catch (e) {
      console.error(e);
    }
  }, [isAuth, openLogin, user?._id, current, loadVideos]);

  // 加入 / 移出列表（原版 ea）
  const handleToggleList = useCallback(async () => {
    if (!isAuth) {
      openLogin(window.location.pathname + window.location.search);
      return;
    }
    try {
      await addToList(user._id, seriesId);
      await loadVideos();
    } catch (e) {
      console.error(e);
    }
  }, [isAuth, openLogin, user?._id, seriesId, loadVideos]);

  // 选择剧集（原版 ec）
  const handleSelectEpisode = useCallback(
    async (idx) => {
      const ep = videos[idx];
      if (!ep) return;
      // 原版 eh：会员专属时点已锁定集只弹会员提示，不切集
      if (ep.isLocked && vipGated) {
        setShowUnlockModal(true);
        setUnlockMessage(t('episode.vipRequiredUnlock'));
        return;
      }
      if (
        ep.isLocked &&
        isAuth &&
        autoUnlock &&
        (ep.coin ?? 0) > 0 &&
        (userInfo.coin ?? 0) >= (ep.coin ?? 0)
      ) {
        setUnlocking(true);
        try {
          if (!(await deductCoin(ep._id))) {
            setAutoUnlock(true);
            return;
          }
          setSeries((prev) =>
            prev?.videos
              ? { ...prev, videos: prev.videos.map((v, i) => (i === idx ? { ...v, isLocked: false } : v)) }
              : prev
          );
        } catch (e) {
          return;
        } finally {
          setUnlocking(false);
        }
      }
      setCurrentIndex(idx);
      setShowMobileSheet(false);
      replace(
        episodeHref({ _id: seriesId, name: series?.movieSeriesName }, ep.episodeNumber),
        undefined,
        { shallow: true }
      );
    },
    [videos, isAuth, autoUnlock, userInfo.coin, deductCoin, replace, seriesId, series?.movieSeriesName, vipGated, t]
  );

  // 分享（原版 ed）
  const handleShare = useCallback(async () => {
    const url = window.location.href;
    const title = series?.movieSeriesName || t('appName');
    if (navigator.share) {
      try {
        await navigator.share({ title, url });
        return;
      } catch (e) {
        if (e?.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
    } catch (e) {}
  }, [series?.movieSeriesName, t]);

  // 移动端上下滑动切集
  const handleTouchStart = useCallback((e) => {
    containerTouchY.current = e.changedTouches[0].clientY;
  }, []);
  const handleTouchEnd = useCallback(
    (e) => {
      const dy = e.changedTouches[0].clientY - containerTouchY.current;
      if (Math.abs(dy) > 60) {
        if (dy < 0 && currentIndex < videos.length - 1) handleSelectEpisode(currentIndex + 1);
        if (dy > 0 && currentIndex > 0) handleSelectEpisode(currentIndex - 1);
      }
    },
    [currentIndex, videos.length, handleSelectEpisode]
  );

  if (!slug) return null;
  if (!seriesId) {
    return (
      <div className="h-screen flex items-center justify-center text-white/60 bg-black">
        {t('episode.invalidUrl')}
        <Link href="/" className="text-demo-pink ml-2">
          {t('episode.goHome')}
        </Link>
      </div>
    );
  }

  return (
    <div className="h-[calc(100vh-88px)] md:h-[calc(100vh-56px)] overflow-hidden">
      <AdCountdown open={showAdCountdown} seconds={3} />
      <EpisodePlayerView
        series={series}
        videos={videos}
        current={current}
        currentIndex={currentIndex}
        loading={loading}
        userInfo={userInfo}
        user={user}
        videoRef={videoRef}
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        onLike={handleLike}
        onToggleList={handleToggleList}
        onShowEpisodes={() => setShowMobileSheet(true)}
        onShowUnlock={() => {
          if (!isAuth) {
            openLogin(window.location.pathname + window.location.search);
            return;
          }
          // 原版：会员专属直接跳 /account/vip
          if (vipGated) {
            push('/account/vip');
            return;
          }
          setShowUnlockModal(true);
        }}
        onJoinVip={() => {
          if (!isAuth) {
            openLogin(window.location.pathname + window.location.search);
            return;
          }
          push('/account/vip');
        }}
        onShare={handleShare}
        onSelectEpisode={handleSelectEpisode}
        showMobileSheet={showMobileSheet}
        onCloseMobileSheet={() => setShowMobileSheet(false)}
        showUnlockModal={showUnlockModal}
        onCloseUnlockModal={() => setShowUnlockModal(false)}
        unlocking={unlocking}
        watchingAd={watchingAd}
        unlockMessage={unlockMessage}
        onUnlock={unlockWithCoin}
        onWatchAd={unlockWithAd}
        onTopUp={() => push('/account/wallet')}
        autoUnlock={autoUnlock}
        onToggleAutoUnlock={toggleAutoUnlock}
        adWatchCount={userInfo.episodeUnlockAds ?? 0}
        maxAdCount={maxAdCount}
        needsVip={vipGated}
      />
    </div>
  );
}
