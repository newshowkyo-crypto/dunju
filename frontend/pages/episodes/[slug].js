import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import usePlayerDialog from '../../lib/useDialog';
import { useRouter } from 'next/router';
import Link from 'next/link';
import { useApp } from '../../lib/store';
import { useCollection } from '../../lib/collection';
import { useUI } from '../../lib/ui';
import {
  assetUrl,
  getToken,
  episodeHref,
  fetchVideosForSeries,
  fetchRenditions,
  pickRendition,
  deductCoinForVideoView,
  viewAdToUnlockVideo,
  setAutoUnlock as unlockEpisodesAuto,
  likeVideo,
  reportWatchProgress,
} from '../../lib/api';
import { addWatchHistory, getResumeTime, saveResumeTime } from '../../lib/watchHistory';
import { srtToVtt } from '../../lib/subtitle';
// L103：档位/凭证/媒体流失败时的有界回退解析（选中档→其它档→原始媒体→直链）
import { PLAYBACK_STATUS, usePlaybackSource } from '../../lib/playback-source';
// L46：播放归因（未授权分析用途时 trackAnalytics 内部直接忽略）
import { trackAnalytics } from '../../lib/analytics';
import { LANGS } from '../../lib/i18n';
import SeoHead from '../../components/SeoHead';
// L40：SSR 元数据与首屏数据预取
import {
  resolvePublishPolicy,
  buildCanonical,
  buildHreflangAlternates,
} from '../../lib/site-meta';
import { fetchServerJsonResult, absoluteAssetUrl } from '../../lib/server-fetch';
// L19：只保留真实广告路径与同意门；移除演示单元、模拟倒计时与默认预加载
import { showAd, hasAdConsent, setAdConsent } from '../../lib/ad';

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
function autoUnlockKey(userId, seriesId) {
  return userId && seriesId ? 'LumeDrama_auto_unlock_' + userId + '_' + seriesId : '';
}

// 只有普通付费锁可以扣币或看广告。旧接口缺少单集授权状态时才回退到整剧会员标记。
function episodeGate(episode, legacyVip) {
  if (!episode) return null;
  if (!episode.playbackStatus && legacyVip) return 'vip_required';
  if (!episode.isLocked) return null;
  return episode.playbackStatus || 'locked';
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
  const { t } = useApp();
  return (
    <button type="button" onClick={onClick} aria-current={active ? 'step' : undefined}
      aria-label={t('episode.label') + ' ' + episode.episodeNumber + (locked ? ' · ' + t('episode.locked') : '')}
      className={`episode-chip ${active ? 'episode-chip-active' : ''}`}>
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
        <div className="px-5 pt-5 pb-2 flex items-center gap-1.5 text-xs text-white/60 min-w-0">
          <Link href="/" className="hover:text-white/70 shrink-0 inline-flex items-center min-h-9 min-w-8">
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
              aria-label={t('episode.like')} aria-pressed={!!current?.isLike} onClick={onLike}
              className="inline-flex min-h-11 min-w-11 items-center gap-1.5 text-white/80 hover:text-white transition"
            >
              <LikeIcon filled={current?.isLike} className="w-5 h-5" />
              <span className="text-sm">{current?.totalLikes || 0}</span>
            </button>
            <button
              type="button"
              onClick={onShare}
              className="inline-flex min-h-11 min-w-11 items-center gap-1.5 text-white/80 hover:text-white transition"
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
            {series?.localized?.description || series?.movieSeriesDescription || t('content.noContent')}
          </p>
        </div>

        <div className="px-5 pt-5 pb-8">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold text-white capitalize">
              {t('episode.episodeList')} {seriesName}
            </h2>
            <span className="text-xs text-white/60">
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
                      active ? 'text-white font-medium' : 'text-white/60 hover:text-white/70'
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
                className="ml-auto text-xs text-white/60 hover:text-white/70"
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
  adEnabled = true,
  consentNeeded = false,
  onAllowAds,
  needsVip = false,
  onJoinVip,
}) {
  const { t } = useApp();
  const dialog = usePlayerDialog(open && !!current);
  if (!open || !current) return null;
  const adLimitReached = maxAdCount > 0 && adWatchCount >= maxAdCount;

  return (
    <dialog ref={dialog} className="episode-dialog" aria-labelledby="unlock-title" onCancel={onClose}>
      <div className="relative">
        <button
          type="button"
          onClick={onClose}
          aria-label={t('common.cancel')}
          className="absolute top-3 end-3 z-10 w-11 h-11 grid place-items-center rounded-full bg-black/30 text-white hover:bg-black/60"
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
          <h3 id="unlock-title" className="text-white text-xl font-bold text-center mb-1 px-8">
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

          {message && <p role="alert" className="text-red-300 text-sm text-center mb-3">{message}</p>}

          {consentNeeded && (
            <button
              type="button"
              onClick={onAllowAds}
              className="w-full py-3 rounded-lg font-semibold mb-3 border border-white/20 text-white hover:bg-white/5"
            >
              {t('episode.allowAds')}
            </button>
          )}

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
              {adEnabled && (maxAdCount > 0 || adWatchCount > 0) && (
                <button
                  type="button"
                  onClick={onWatchAd}
                  disabled={unlocking || watchingAd || adLimitReached || !adEnabled}
                  className={`w-full py-3.5 rounded-lg font-semibold mb-3 flex flex-col items-center gap-0.5 disabled:opacity-50 ${
                    adLimitReached || !adEnabled ? 'bg-white/20 text-white/60' : 'btn-demo'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <path d="M18 4l2 4h-3l-2-4h-2l2 4h-3l-2-4H8l2 4H7L5 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V4h-4z" />
                    </svg>
                    {t(!adEnabled ? 'episode.adsDisabled' : watchingAd ? 'rewards.watching' : 'episode.watchAdToUnlock')}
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
                className="btn-demo w-full py-3.5 rounded-lg font-bold text-white disabled:opacity-60 flex items-center justify-center gap-2"
              >
                <LockIcon className="w-4 h-4" />
                {t(unlocking ? 'episode.unlocking' : 'episode.unlockButton', { coins: current.coin })}
              </button>

              <button
                type="button"
                onClick={onTopUp}
                className="w-full text-center text-sm text-white/80 mt-2 min-h-11 hover:text-white"
              >
                {t('dashboard.topUp')}
              </button>
            </>
          )}

          {!needsVip && <>
          <button
            type="button"
            aria-pressed={autoUnlock}
            aria-describedby="auto-unlock-hint"
            onClick={onToggleAutoUnlock}
            className="mt-2 mx-auto min-h-11 flex items-center gap-2 px-4 py-2 rounded-md bg-white/10 hover:bg-white/15 transition"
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
          <p id="auto-unlock-hint" className="text-xs text-white/70 text-center mt-2">{t('episode.autoUnlockHint')}</p>
          </>}
        </div>
      </div>
    </dialog>
  );
}

// ===== 移动端剧集面板（原版 L） =====
function MobileEpisodeSheet({ open, onClose, videos, currentIndex, onSelectEpisode }) {
  const { t } = useApp();
  const dialog = usePlayerDialog(open);
  if (!open) return null;
  return (
    <dialog ref={dialog} className="episode-dialog episode-sheet" aria-label={t('episode.allEpisodes')} onCancel={onClose}>
      <div className="w-full bg-demo-panel rounded-t-2xl max-h-[75vh] flex flex-col">
        <div className="px-5 pt-6 pb-3 flex justify-between items-center border-b border-white/10">
          <h3 className="text-xl font-bold text-white">{t('episode.allEpisodes')}</h3>
          <button type="button" aria-label={t('common.cancel')} onClick={onClose} className="text-white/80 w-11 h-11 grid place-items-center">
            <CloseIcon />
          </button>
        </div>
        <div className="p-5 overflow-y-auto main-scrollbar">
          <div className="grid grid-cols-4 gap-3">
            {videos.map((ep, i) => (
              <button
                key={ep._id}
                type="button"
                aria-current={i === currentIndex ? 'step' : undefined}
                aria-label={t('episode.label') + ' ' + ep.episodeNumber + (ep.isLocked ? ' · ' + t('episode.locked') : '')}
                onClick={() => onSelectEpisode(i)}
                className={`py-3 rounded-lg text-sm font-medium flex items-center justify-center gap-1 ${
                  i === currentIndex
                    ? 'episode-current'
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
    </dialog>
  );
}

// L38：字幕轨道唯一口径。优先使用后端新结构 subtitles，旧 subtitleUrls 仅作兼容回退；
// 展示名沿用 frontend/lib/i18n.js 的 LANGS，保证与后台语言下拉同一份目录。
const SUBTITLE_NAMES = Object.fromEntries(LANGS.map((l) => [l.code, l.name]));

function subtitleOptionsOf(video) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(video?.subtitles) ? video.subtitles : []) {
    const language = String(raw?.language || '').trim();
    const url = String(raw?.url || '').trim();
    if (!language || !url || seen.has(language)) continue;
    seen.add(language);
    out.push({
      language,
      url,
      label: String(raw?.label || '').trim() || SUBTITLE_NAMES[language] || language,
    });
  }
  const legacy = video?.subtitleUrls || {};
  for (const [language, url] of Object.entries(legacy)) {
    const value = String(url || '').trim();
    if (!value || seen.has(language)) continue;
    seen.add(language);
    out.push({ language, url: value, label: SUBTITLE_NAMES[language] || language });
  }
  return out;
}

// 自动档：先跟随应用语言，再 zh/en 回退，最后任一可用字幕；显式档只看所选语言。
function subtitleCandidates(options, choice, lang) {
  if (choice === 'off') return [];
  const preferred = choice === 'auto' ? [lang, 'zh', 'en'] : [choice];
  const picked = [];
  const used = new Set();
  for (const code of preferred) {
    const hit = options.find((o) => o.language === code && !used.has(o.language));
    if (hit) {
      picked.push(hit);
      used.add(hit.language);
    }
  }
  if (choice === 'auto') {
    for (const option of options) {
      if (!used.has(option.language)) {
        picked.push(option);
        used.add(option.language);
      }
    }
  }
  return picked;
}

function SubtitleControl({ options, choice, onChoose, t }) {
  if (!options.length) return null;
  const tracks = [
    { language: 'off', label: t('episode.subtitleOff') },
    { language: 'auto', label: t('episode.subtitleAuto') },
    ...options,
  ];
  return (
    <label className="ep-captions">
      <span aria-hidden="true">CC <bdi>{tracks.find((track) => track.language === choice)?.label}</bdi></span>
      <select aria-label={t('episode.subtitleTracks')} value={choice}
        onChange={(event) => onChoose(event.target.value)}>
        {tracks.map((track) => <option key={track.language} value={track.language}>{track.label}</option>)}
      </select>
    </label>
  );
}

// L19：移除模拟广告倒计时组件（原版模块 4080 的本地假播放路径）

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
  playableSrc,
  // L103：全部候选不可用时给出最终反馈；媒体错误驱动有界回退
  playbackExhausted = false,
  onMediaError,
  onPlaying,
  onRetry,
  fetchFailed,
  // L86：真实转码档位列表、当前选择与切换回调由页面持有并下发
  renditions = [],
  renditionName = '',
  onSelectRendition,
  onUnlock,
  onWatchAd,
  onTopUp,
  autoUnlock,
  onToggleAutoUnlock,
  adWatchCount,
  maxAdCount,
  adEnabled,
  consentNeeded,
  onAllowAds,
  gate,
  nextGate,
  onJoinVip,
}) {
  const { t, lang } = useApp();
  const coinBalance = userInfo?.coin ?? user?.coin ?? 0;
  const needsVip = gate === 'vip_required';

  // L38：字幕轨道来自后端受控下发（未授权时后端已清空），本地只做选择与解析。
  const subtitleOptions = useMemo(() => subtitleOptionsOf(current), [current]);
  const [subtitleChoice, setSubtitleChoice] = useState('auto');
  const [subBlob, setSubBlob] = useState(null);
  const [subError, setSubError] = useState('');
  // 切换剧集时恢复默认档位，避免把上一集的「关闭」带到下一集
  useEffect(() => {
    setSubtitleChoice('auto');
    setSubBlob(null);
    setSubError('');
  }, [current?._id]);

  const candidates = useMemo(
    () => subtitleCandidates(subtitleOptions, subtitleChoice, lang),
    [subtitleOptions, subtitleChoice, lang]
  );

  useEffect(() => {
    let alive = true;
    let blob = null;
    let index = 0;
    setSubBlob(null);
    setSubError('');
    const tryNext = () => {
      if (!alive) return;
      if (index >= candidates.length) {
        if (candidates.length) {
          setSubError(t('episode.subtitleUnavailable'));
        }
        return;
      }
      const option = candidates[index];
      index += 1;
      fetch(assetUrl(option.url))
        .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`subtitle fetch ${r.status}`))))
        .then((text) => {
          if (!alive) return;
          blob = URL.createObjectURL(new Blob([srtToVtt(text)], { type: 'text/vtt' }));
          setSubBlob({ blob, lang: option.language });
        })
        .catch(() => tryNext());
    };
    tryNext();
    return () => {
      alive = false;
      if (blob) URL.revokeObjectURL(blob);
    };
  }, [candidates, subtitleChoice, t]);

  const touchStart = useRef(null);
  const lastToggle = useRef(0);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [ended, setEnded] = useState(false);
  useEffect(() => { setEnded(false); }, [current?._id]);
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
          className="ep-frame relative h-full w-full max-w-[480px] mx-auto lg:max-h-full lg:aspect-[9/16] lg:w-auto lg:h-full"
          onTouchStart={onTouchStart}
          onTouchEnd={onTouchEnd}
        >
          {loading && (
            <div role="status" className="absolute inset-0 flex flex-col items-center justify-center gap-4 z-30 text-sm text-white/80">
              <div aria-hidden="true" className="w-10 h-10 border-2 border-demo-pink border-t-transparent rounded-full motion-safe:animate-spin" />
              {t('common.loading')}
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
                    src={playableSrc}
                    onPlaying={onPlaying}
                    className="w-full h-full object-contain lg:object-cover"
                    controls
                    playsInline
                    autoPlay
                    onError={onMediaError}
                    onEnded={() => setEnded(true)}
                    onPlay={() => { setEnded(false); showControls(); }}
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
                        src={subBlob.blob}
                        srcLang={subBlob.lang}
                        label={subtitleOptions.find((item) => item.language === subBlob.lang)?.label}
                        default
                        key={`${current._id}-${subBlob.lang}`}
                      />
                    )}
                  </video>
                )}

                {/* L86：仅在授权且存在多档时展示清晰度切换；单档/回退不增加噪音 */}
                {!current.isLocked && renditions.length > 1 && (
                  <div className="ep-quality absolute top-16 end-3 z-40">
                    <select
                      value={renditionName}
                      onChange={(e) => onSelectRendition?.(e.target.value)}
                      className="bg-black/70 text-white text-xs rounded-lg px-2 min-h-11 border border-white/20"
                      data-quality-picker
                      aria-label={t('episode.quality')}
                    >
                      {renditionName === 'original' && (
                        <option value="original" disabled>{t('episode.originalQuality')}</option>
                      )}
                      {renditions.map((item) => (
                        <option key={item.name} value={item.name}>
                          {item.name}
                          {item.height && item.name !== `${item.height}p` ? ` (${item.height}p)` : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {gate && (
                <div
                  className="ep-lock absolute inset-0 z-20 flex items-center justify-center"
                  style={{ background: '#170A0AE0' }}
                >
                  <div className="text-center px-8">
                    <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-black/40 flex items-center justify-center">
                      <LockIcon className="w-8 h-8 text-white" />
                    </div>
                    {needsVip || gate === 'locked' ? (
                      <>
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
                      </>
                    ) : (
                      <p role="status" className="text-white font-semibold">{t('playback.unavailable')}</p>
                    )}
                  </div>
                </div>
              )}

              <Link
                href="/"
                aria-label={t('common.backHome')}
                className="hidden lg:flex absolute top-3 start-3 z-30 w-11 h-11 rounded-full bg-black/50 items-center justify-center text-white/80 hover:text-white hover:bg-black/70 transition"
              >
                <BackIcon className="w-5 h-5" />
              </Link>

              <div className="ep-toolbar lg:hidden absolute top-0 inset-x-0 z-30 px-4 pt-4 pb-8 flex items-center justify-between bg-gradient-to-b from-black/80 to-transparent">
                <Link href="/" aria-label={t('common.backHome')} className="episode-action-btn !p-2 w-11 h-11 grid place-items-center shrink-0">
                  <BackIcon />
                </Link>
                <span className="min-w-0 text-sm font-medium truncate max-w-[38%] capitalize">
                  {series?.movieSeriesName}
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <SubtitleControl
                    options={subtitleOptions}
                    choice={subtitleChoice}
                    onChoose={setSubtitleChoice}
                    t={t}
                  />
                  <Link
                    href="/account/wallet"
                    aria-label={t('shopping.balance', { n: coinBalance })}
                    className="ep-balance flex items-center gap-1 text-sm min-h-11 px-2"
                  >
                    <CoinIcon className="w-4 h-4 shrink-0" />
                    <bdi className="truncate max-w-[19vw]">{coinBalance}</bdi>
                  </Link>
                </div>
              </div>

              <div className="hidden lg:block absolute top-2 end-3 z-40">
                <SubtitleControl
                  options={subtitleOptions}
                  choice={subtitleChoice}
                  onChoose={setSubtitleChoice}
                  t={t}
                />
              </div>

              {subError && (
                <div className="absolute left-3 top-14 lg:top-12 z-30 max-w-[70%] rounded bg-black/60 px-2 py-1 text-xs text-yellow-300">
                  {subError}
                </div>
              )}

              {/* L103：候选全部不可用时的最终反馈（测试与真实用户都可感知） */}
              {(playbackExhausted || fetchFailed) && (
                <div
                  role="alert"
                  data-playback-status={playbackExhausted ? 'exhausted' : 'failed'}
                  className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-30 rounded bg-black/70 px-4 py-2 text-sm text-white"
                >
                  {t(fetchFailed ? 'content.loadFailed' : 'playback.unavailable')}
                  <button type="button" onClick={onRetry} className="guest-action mt-3">{t('common.retry')}</button>
                </div>
              )}

              {ended && !current.isLocked && currentIndex < videos.length - 1 && (
                <button type="button" className="guest-action absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-30"
                  onClick={() => onSelectEpisode(currentIndex + 1)}>
                  {t('episode.next')}
                  {nextGate === 'locked' && <>
                    <LockIcon className="w-4 h-4" />
                    {t('episode.coinsToUnlock', { coins: videos[currentIndex + 1]?.coin })}
                  </>}
                </button>
              )}
              <div className="ep-tools lg:hidden absolute end-3 bottom-[23%] flex flex-col gap-3 z-30">
                <button
                  type="button"
                  aria-label={t('episode.like')} aria-pressed={!!current?.isLike} onClick={onLike}
                  className="episode-action-btn flex flex-col items-center !p-[12px] gap-0.5"
                >
                  <LikeIcon filled={current.isLike} className="w-6 h-6" />
                  <span className="text-[10px] text-white/80">{current.totalLikes || 0}</span>
                </button>
                <button type="button" aria-label={t('dashboard.myList')} aria-pressed={!!series?.isAddedList} onClick={onToggleList} className="episode-action-btn !p-[12px]">
                  <ListIcon added={series?.isAddedList} className="w-6 h-6" />
                </button>
                <button type="button" aria-label={t('episode.allEpisodes')} onClick={onShowEpisodes} className="episode-action-btn !p-[12px]">
                  <EpisodeIcon className="w-6 h-6" />
                  <span className="block text-[11px] pt-1">{current.episodeNumber}/{videos.length}</span>
                </button>
                <button type="button" aria-label={t('episode.share')} onClick={onShare} className="episode-action-btn !p-[12px]">
                  <ShareIcon className="w-6 h-6" />
                </button>
              </div>

              {(current.isLocked || !subBlob) && <div
                className={`ep-strip lg:hidden absolute bottom-14 inset-x-0 z-30 px-4 pb-2 pt-10 bg-gradient-to-t from-black via-black/80 to-transparent transition-opacity duration-300 ${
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
                    className="text-demo-pink text-sm font-medium min-h-11 px-2"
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
                        aria-current={idx === currentIndex ? 'step' : undefined}
                        aria-label={t('episode.label') + ' ' + ep.episodeNumber + (ep.isLocked ? ' · ' + t('episode.locked') : '')}
                        onClick={() => onSelectEpisode(idx)}
                        className={`shrink-0 min-h-11 min-w-11 px-4 py-2 rounded-lg text-sm font-medium flex items-center justify-center gap-1 ${
                          idx === currentIndex ? 'episode-current' : 'bg-demo-action text-white/70'
                        }`}
                      >
                        {ep.isLocked && <LockIcon className="w-3 h-3 opacity-80" />}
                        {ep.episodeNumber}
                      </button>
                    );
                  })}
                </div>
              </div>}
            </>
          )}

          {!loading && !current && (
            <div className="absolute inset-0 flex flex-col items-center justify-center overflow-y-auto p-5 text-center text-white">
              <p role={fetchFailed ? 'alert' : 'status'} className="font-medium">
                {t(fetchFailed ? 'content.loadFailed' : 'episode.noEpisodes')}
              </p>
              <div className="flex flex-wrap justify-center">
                {fetchFailed && <button className="guest-action" type="button" onClick={onRetry}>{t('common.retry')}</button>}
                <Link href="/" className="guest-action">{t('episode.goHome')}</Link>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="hidden lg:flex flex-col gap-2 items-center justify-center shrink-0 px-2">
        <button
          type="button"
          onClick={() => onSelectEpisode(currentIndex - 1)}
          disabled={currentIndex <= 0}
          className="w-11 h-11 rounded-full bg-white/10 border border-white/10 flex items-center justify-center text-white/70 hover:bg-white/15 hover:text-white disabled:opacity-30 disabled:cursor-not-allowed transition"
          aria-label={t('episode.prev')}
        >
          <ChevronUp />
        </button>
        <button
          type="button"
          onClick={() => onSelectEpisode(currentIndex + 1)}
          disabled={currentIndex >= videos.length - 1}
          className="w-11 h-11 rounded-full bg-white/10 border border-white/10 flex items-center justify-center text-white/70 hover:bg-white/15 hover:text-white disabled:opacity-30 disabled:cursor-not-allowed transition"
          aria-label={t('episode.next')}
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
        adEnabled={adEnabled}
        consentNeeded={consentNeeded}
        onAllowAds={onAllowAds}
        needsVip={needsVip}
        onJoinVip={onJoinVip}
      />
    </div>
  );
}

// ===== 页面（原版 B） =====
// L40：服务端预取 + 元数据（详情接口同源，保证 SSR HTML 包含当前语言内容）。
export async function getServerSideProps(context) {
  const { params, locale, req, query, res: httpResponse } = context;
  const rawSlug = String(params?.slug || '');
  const match = rawSlug.match(/([a-f\d]{24})$/i);
  const { siteUrl, indexable } = resolvePublishPolicy({ req });
  // L68：地区只取显式市场信号（URL / x-region），不再从界面语言推导。
  const rawRegion = String(query?.region || '').trim().toLowerCase();
  const region = /^[a-z]{2}$/.test(rawRegion) ? rawRegion : null;

  if (!match) {
    return { notFound: true };
  }
  const seriesId = match[1];
  const epMatch = rawSlug.match(/^episode-(\d+)-/i);
  // L73：slug 声明的集号必须是真实存在的剧集，否则按不存在反馈（禁止索引空播放页）。
  const requestedEpisode = epMatch ? parseInt(epMatch[1], 10) : null;
  const qs = [`movieSeriesId=${encodeURIComponent(seriesId)}`];
  if (region) qs.push(`region=${encodeURIComponent(region)}`);
  // L67：SSR/OG 只做公开投影——不透传 Authorization，私有字段由客户端登录后刷新。
  const result = await fetchServerJsonResult(
    `/api/client/shortVideo/loadMovieSeriesVideosForUser?${qs.join('&')}`,
    { locale, region }
  );
  // L73：上游暂时故障不得写成永久 404——直接 503 且不产出 HTML。
  if (!result.ok) {
    httpResponse.statusCode = 503;
    httpResponse.setHeader('Content-Type', 'text/plain; charset=utf-8');
    httpResponse.end('Service Unavailable');
    return { props: {} };
  }
  const res = result.payload;
  if (!res || !res.status || !res.data) {
    return { notFound: true };
  }

  const publicAccess = res.data.publicAccess || {};
  // L73：撤下 / 未发布按策略反馈为不存在；限地区内容仍可访问但不得被索引。
  if (publicAccess.published === false) {
    return { notFound: true };
  }
  const videos = Array.isArray(res.data.videos) ? res.data.videos : [];
  if (
    requestedEpisode !== null &&
    !videos.some((v) => Number(v.episodeNumber) === requestedEpisode)
  ) {
    return { notFound: true };
  }
  const pageIndexable = indexable && publicAccess.listed !== false;
  const availableLanguages = Array.isArray(res.data.languages)
    ? res.data.languages
    : undefined;
  // L73：canonical 使用不含片名的规范集地址，避免同一集多种 slug 造成重复 URL。
  const canonicalEpisode =
    requestedEpisode ?? Number(videos[0]?.episodeNumber ?? 1);
  const pathname = `/episodes/episode-${canonicalEpisode}-${seriesId}`;
  const titleSuffix = requestedEpisode ? `EP${requestedEpisode} ` : '';

  const localized = res.data.localized || {};
  return {
    props: {
      initialSeries: res.data,
      rawSlug,
      seo: {
        indexable: pageIndexable,
        title: `${titleSuffix}${localized.name || res.data.movieSeriesName || ''}`.trim(),
        description:
          localized.description || res.data.movieSeriesDescription || '',
        canonical: buildCanonical(siteUrl, locale, pathname),
        alternates: buildHreflangAlternates(siteUrl, locale, pathname, availableLanguages),
        image:
          absoluteAssetUrl(localized.thumbnail || res.data.movieSeriesThumbnail, siteUrl) ||
          `${siteUrl}/assets/images/mainLogo.png`,
      },
    },
  };
}

export default function EpisodePage(props) {
  const { user, mounted } = useApp();
  const router = useRouter();
  const id = parseId(router.query.slug || router.query.s || props.rawSlug || '');
  return <EpisodeSession key={id + ':' + (user?._id || 'guest')} {...props} mounted={mounted} />;
}

function EpisodeSession({ initialSeries, rawSlug, seo = {}, mounted }) {
  const router = useRouter();
  const { t, user, isAuth, settings, isAnonymous, showToast, setUser } = useApp();
  const { openLogin } = useUI();
  const { push, replace } = router;
  const slug = router.query?.slug || router.query?.s || rawSlug || '';
  const seriesId = parseId(slug);
  const collection = useCollection();
  const inList = collection.saved(seriesId);
  // L19：前台状态与服务端开关同步（关闭时任何入口都不发起广告请求/解锁）
  const adUnlockEnabled = settings?.ads?.unlockEnabled === true;

  const videoRef = useRef(null);
  const containerTouchY = useRef(0);
  // L86：换源前的恢复点；切集归零，避免把上一集进度带到新一集
  const resumeRef = useRef(0);
  const resumeVideoRef = useRef(null);

  // L40：服务端预取作为首帧数据；展示层统一改用 localized 字段。
  const [series, setSeries] = useState(initialSeries || null);
  const [userInfo, setUserInfo] = useState({ coin: 0, episodeUnlockAds: 0 });
  const [maxAdCount, setMaxAdCount] = useState(0);
  const [currentIndex, setCurrentIndex] = useState(() => {
    const index = initialSeries?.videos?.findIndex((v) => v.episodeNumber === parseEpisodeNumber(slug));
    return index >= 0 ? index : 0;
  });
  const [loading, setLoading] = useState(!initialSeries);
  const [unlocking, setUnlocking] = useState(false);
  const [watchingAd, setWatchingAd] = useState(false);
  const [consentNeeded, setConsentNeeded] = useState(false);
  const [showMobileSheet, setShowMobileSheet] = useState(false);
  const [unlockModalOpen, setShowUnlockModal] = useState(false);
  const preferenceKey = autoUnlockKey(!isAnonymous && user?._id, seriesId);
  const [autoUnlock, setAutoUnlock] = useState(false);
  const [fetchFailed, setFetchFailed] = useState(false);
  const lastLoad = useRef(0);
  const pageVersion = useRef(0);
  const lastPlayed = useRef(null);
  const coinRequest = useRef(false);
  const [unlockMessage, setUnlockMessage] = useState('');
  // L86：该集已发布的真实转码档位与当前选择；拉取失败/未授权时保持空，回退原地址
  const [renditionSet, setRenditionSet] = useState(null);
  const [renditionName, setRenditionName] = useState('');

  const videos = series?.videos || [];
  const current = videos[currentIndex];
  const legacyVip = !!series?.vipUnlock && !(userInfo.isVip || user?.isVip);
  const gate = episodeGate(current, legacyVip);
  const vipGated = gate === 'vip_required';
  const canUnlock = gate === 'locked';
  const showUnlockModal = unlockModalOpen && (canUnlock || vipGated);
  // L103：选中档不可用（凭证失败/媒体流中断）时按候选序列回退，保留同一集进度
  const renditions = useMemo(() => renditionSet && renditionSet.id === current?._id ? renditionSet.list : [], [renditionSet, current?._id]);
  const preferredRenditionUrl = renditionName
    ? renditions.find((item) => item.name === renditionName)?.url || ''
    : '';
  const playback = usePlaybackSource({
    videoId: mounted ? String(current?._id || '') : '',
    videoUrl: String(current?.videoUrl || ''),
    locked: !!current?.isLocked,
    guest: !user?._id,
    renditions,
    preferredUrl: preferredRenditionUrl,
  });
  const { src: playableSrc, status: playbackStatus, handleMediaError } = playback;

  // 只有可播放媒体实际开始播放才记入观看记录，同一集暂停、重试和换档不重复计算。
  const onPlaying = (event) => {
    const media = event.currentTarget;
    if (!mounted || !current?._id || current.isLocked || media.readyState < 2 || !playableSrc ||
        lastPlayed.current === current._id) return;
    lastPlayed.current = current._id;
    void trackAnalytics('play', { videoId: String(current._id) });
    addWatchHistory({
      movieSeriesId: seriesId, videoId: current._id, name: series.movieSeriesName, thumbnail: series.movieSeriesThumbnail,
      currentEpisode: current.episodeNumber, totalEpisodes: videos.length,
    }, user?._id);
  };

  // L46：付费墙浮现时上报一次 paywall 事件
  useEffect(() => {
    if (!showUnlockModal) return undefined;
    void trackAnalytics('paywall', { seriesId: String(seriesId || '') });
    return undefined;
  }, [showUnlockModal, seriesId]);

  // L40：把 localized 覆盖到既有标量键上，仅影响展示，不改变原始数据形状。
  const displaySeries = useMemo(() => {
    if (!series) return null;
    return {
      ...series,
      isAddedList: inList,
      movieSeriesName: series.localized?.name || series.movieSeriesName || '',
      movieSeriesDescription:
        series.localized?.description || series.movieSeriesDescription || '',
      movieSeriesThumbnail:
        series.localized?.thumbnail || series.movieSeriesThumbnail || '',
    };
  }, [series, inList]);

  useEffect(() => {
    // 旧版只按剧存储，不能推断曾授权扣币的是哪位用户。
    try { setAutoUnlock(!!preferenceKey && localStorage.getItem(preferenceKey) === 'true'); }
    catch { setAutoUnlock(false); }
  }, [preferenceKey]);

  const loadVideos = useCallback(
    async ({ silent = false } = {}) => {
      if (!seriesId) return;
      const request = ++lastLoad.current;
      setFetchFailed(false);
      if (!silent) setLoading(true);
      try {
        const res = await fetchVideosForSeries(seriesId, user?._id);
        if (lastLoad.current !== request) return;
        if (res?.status && res?.data) {
          setSeries(res.data);
          if (res.userInfo) setUserInfo(res.userInfo);
          setMaxAdCount(
            res.data?.movieSeriesMaxAdsForFreeView || res.movieSeriesMaxAdsForFreeView || 0
          );
          const ep = parseEpisodeNumber(slug);
          const idx = res.data?.videos?.findIndex((v) => v.episodeNumber === ep);
          setCurrentIndex(idx >= 0 ? idx : 0);
          return true;
        }
        setFetchFailed(true);
      } catch {
        if (lastLoad.current === request) setFetchFailed(true);
      } finally {
        if (lastLoad.current === request) setLoading(false);
      }
    },
    [seriesId, user?._id, slug]
  );

  useEffect(() => {
    // L40：已有 SSR 数据时静默刷新（补齐登录态相关字段）
    if (mounted && seriesId) loadVideos({ silent: !!initialSeries });
    return () => {
      lastLoad.current += 1;
      pageVersion.current += 1;
    };
  }, [mounted, seriesId, loadVideos, initialSeries]);

  // 同一页点赞等操作会刷新剧集列表，但不应取消已发出的解锁。
  const capturePage = useCallback(() => {
    const version = pageVersion.current;
    const token = getToken();
    return () => version === pageVersion.current && token === getToken();
  }, []);

  // L86：拉取该集已发布的真实档位；未授权/未完成/失败都保持空列表，按原流程回退
  useEffect(() => {
    let alive = true;
    setRenditionSet(null);
    setRenditionName('');
    if (!user?._id || !current?._id || current?.isLocked) return () => { alive = false; };
    (async () => {
      try {
        const list = await fetchRenditions(current._id);
        if (!alive || !list.length) return;
        const preferred = pickRendition(list);
        setRenditionSet({ id: current._id, list });
        setRenditionName(preferred.name);
      } catch (e) {
        // 拉档失败不阻塞播放：保持空列表，继续使用原始 videoUrl
      }
    })();
    return () => { alive = false; };
  }, [user?._id, current?._id, current?.isLocked]);

  // L103：自动回退导致换源前同样捕获进度（用户切档由上一段效果负责）
  useEffect(() => {
    const v = videoRef.current;
    if (v && v.src && Number.isFinite(v.currentTime) && v.currentTime > 0) {
      resumeRef.current = v.currentTime;
    }
  }, [playableSrc]);

  // L86：换源（切档/自动选档）前捕获同一集进度；切集重置为 0
  useEffect(() => {
    if (resumeVideoRef.current !== current?._id) {
      resumeVideoRef.current = current?._id;
      lastPlayed.current = null;
      resumeRef.current = getResumeTime(current?._id, user?._id);
      return;
    }
    const v = videoRef.current;
    if (v && v.src && Number.isFinite(v.currentTime) && v.currentTime > 0) {
      resumeRef.current = v.currentTime;
    }
  }, [renditionName, current?._id, user?._id]);

  // 视频加载 / 自动播放；L86：同一集内切档换源后恢复到切换前进度
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !playableSrc) return undefined;
    const resumeAt = resumeRef.current || 0;
    const restore = () => {
      if (resumeAt > 0 && Number.isFinite(resumeAt)) {
        try {
          v.currentTime = resumeAt;
        } catch {
          /* 元数据未就绪时忽略，等待下次 loadedmetadata */
        }
      }
    };
    v.addEventListener('loadedmetadata', restore, { once: true });
    // L103：持续记录播放点，流中断回退后不再依赖换源提交时的瞬时值
    const onTime = () => {
      if (v.src && Number.isFinite(v.currentTime) && v.currentTime > 0) {
        resumeRef.current = v.currentTime;
      }
    };
    v.addEventListener('timeupdate', onTime);
    v.load();
    v.play().catch(() => {});
    return () => {
      v.removeEventListener('loadedmetadata', restore);
      v.removeEventListener('timeupdate', onTime);
    };
  }, [current?._id, playableSrc]);

  // 按账号保存断点。暂停、后台切换、换集时刷新本地记录，避免每帧写入。
  useEffect(() => {
    const v = videoRef.current;
    const id = current?._id;
    if (!v || !id || current.isLocked || !playableSrc) return undefined;
    let last = 0;
    let sent = -1;
    const token = getToken();
    const save = (flush) => {
      if (lastPlayed.current !== id || !Number.isFinite(v.currentTime)) return;
      const now = Math.floor(v.currentTime);
      if (now < 1 || (!flush && Math.abs(now - last) < 2)) return;
      const position = v.ended || v.duration - now <= 1 ? 0 : now;
      if (now !== last) saveResumeTime(id, user?._id, position, new Date().toISOString());
      last = now;
      if (user?._id && token && token === getToken() && (sent < 0 || Math.abs(now - sent) >= 10 || (flush && now !== sent))) {
        sent = now;
        reportWatchProgress(user._id, id, position, seriesId).catch(() => {});
      }
    };
    const time = () => save(false);
    const flush = () => save(true);
    v.addEventListener('timeupdate', time);
    v.addEventListener('pause', flush);
    window.addEventListener('pagehide', flush);
    return () => {
      flush();
      v.removeEventListener('timeupdate', time);
      v.removeEventListener('pause', flush);
      window.removeEventListener('pagehide', flush);
    };
  }, [current?._id, current?.isLocked, user?._id, playableSrc, seriesId]);

  // L19：移除锁定集/解锁弹窗/下一集 80% 的默认广告预加载——
  // 未获得同意前不得发起任何第三方广告请求。

  // 扣币（原版 ei）
  const deductCoin = useCallback(
    async (videoId) => {
      if (coinRequest.current || !user?._id || isAnonymous) return false;
      coinRequest.current = true;
      const onSamePage = capturePage();
      try {
        const res = await deductCoinForVideoView({ shortVideoId: videoId });
        if (!onSamePage()) return false;
        if (!res?.status) throw new Error();
        if (res.data?.newlyUnlocked) void trackAnalytics('unlock');
        if (res.userCoin != null) {
          setUserInfo((prev) => ({ ...prev, coin: res.userCoin }));
          setUser((prev) => prev?._id === user._id ? { ...prev, coin: res.userCoin, coins: res.userCoin } : prev);
        }
        return true;
      } catch {
        if (onSamePage()) setUnlockMessage(t('episode.unlockFailed'));
        return false;
      } finally {
        coinRequest.current = false;
      }
    },
    [user?._id, isAnonymous, setUser, t, capturePage]
  );

  // 金币解锁（原版 eo）
  const unlockWithCoin = useCallback(async () => {
    if (!canUnlock) return;
    if (!isAuth || isAnonymous) {
      openLogin(window.location.pathname + window.location.search);
      return;
    }
    if (!current) return;
    setUnlocking(true);
    setUnlockMessage('');
    try {
      if (await deductCoin(current._id)) {
        setShowUnlockModal(false);
        await loadVideos({ silent: true });
      }
    } catch (e) {
      setUnlockMessage(e?.response?.data?.message || t('episode.unlockFailed'));
    } finally {
      setUnlocking(false);
    }
  }, [canUnlock, isAuth, isAnonymous, openLogin, current, deductCoin, loadVideos, t]);

  // 看广告解锁（原版 es）
  const unlockWithAd = useCallback(async () => {
    if (!canUnlock) return;
    if (!isAuth || isAnonymous) {
      openLogin(window.location.pathname + window.location.search);
      return;
    }
    if (!current || !seriesId) return;
    // L19：开关关闭时直接拒绝，不发起任何广告请求/解锁
    if (!adUnlockEnabled) {
      setUnlockMessage(t('episode.adsDisabled'));
      return;
    }
    if (!hasAdConsent()) {
      setConsentNeeded(true);
      setUnlockMessage(t('episode.consentRequired'));
      return;
    }
    const watched = userInfo.episodeUnlockAds ?? 0;
    if (maxAdCount > 0 && watched >= maxAdCount) {
      setUnlockMessage(t('episode.adLimitReached'));
      return;
    }
    setWatchingAd(true);
    setUnlockMessage('');
    const onSamePage = capturePage();
    try {
      // 真实平台广告：无填充/被关闭都会抛错，服务端不会收到解锁请求
      await showAd();
      if (!onSamePage()) return;
      const res = await viewAdToUnlockVideo({ shortVideoId: current._id });
      if (!onSamePage()) return;
      if (res?.status) {
        if (res.data?.newlyUnlocked) void trackAnalytics('unlock');
        setShowUnlockModal(false);
        await loadVideos({ silent: true });
      } else {
        setUnlockMessage(res?.message || t('episode.unlockFailed'));
      }
    } catch (e) {
      if (!onSamePage()) return;
      const msg = e?.message || '';
      if (msg === 'ad_consent_missing') {
        setConsentNeeded(true);
        setUnlockMessage(t('episode.consentRequired'));
      } else if (msg === 'ad_closed') setUnlockMessage(t('episode.adClosed'));
      else if (['no_ad_unit', 'gpt_load_failed', 'slot_define_failed', 'ad_empty', 'ad_show_failed'].includes(msg))
        setUnlockMessage(t('episode.adLoadFailed'));
      else setUnlockMessage(e?.response?.data?.message || t('episode.unlockFailed'));
    } finally {
      setWatchingAd(false);
    }
  }, [canUnlock, isAuth, isAnonymous, openLogin, current, seriesId, userInfo.episodeUnlockAds, maxAdCount, adUnlockEnabled, t, loadVideos, capturePage]);

  // L19：广告同意授权——仅在用户明确同意后允许第三方请求
  const allowAds = useCallback(() => {
    setAdConsent(true);
    setConsentNeeded(false);
    setUnlockMessage('');
  }, []);

  const toggleAutoUnlock = useCallback(() => {
    if (!preferenceKey || !current) {
      openLogin(router.asPath);
      return;
    }
    const next = !autoUnlock;
    try {
      localStorage.setItem(preferenceKey, String(next));
      setAutoUnlock(next);
      setUnlockMessage('');
      // 服务端记录偏好审计，扣币仍按每一集的服务端授权结果执行。
      unlockEpisodesAuto(user._id, seriesId, current._id, next).catch(() => {});
    } catch {
      setAutoUnlock(false);
      setUnlockMessage(t('episode.preferenceUnavailable'));
    }
  }, [autoUnlock, preferenceKey, current, openLogin, router.asPath, seriesId, user?._id, t]);

  // 点赞（原版 er）
  const handleLike = useCallback(async () => {
    if (!isAuth || isAnonymous) {
      openLogin(window.location.pathname + window.location.search);
      return;
    }
    const onSamePage = capturePage();
    try {
      await likeVideo(user._id, current._id);
      if (onSamePage()) await loadVideos({ silent: true });
    } catch {
      if (onSamePage()) showToast(t('content.loadFailed'), 'error');
    }
  }, [isAuth, isAnonymous, openLogin, user?._id, current, loadVideos, showToast, t, capturePage]);

  const handleToggleList = () => collection.toggle({
    _id: seriesId, name: displaySeries?.movieSeriesName, thumbnail: displaySeries?.movieSeriesThumbnail,
  });

  // 选择剧集（原版 ec）
  const handleSelectEpisode = useCallback(
    async (idx) => {
      const ep = videos[idx];
      if (!ep || coinRequest.current || unlocking || watchingAd) return;
      setShowMobileSheet(false);
      setUnlockMessage('');
      // 原版 eh：会员专属时点已锁定集只弹会员提示，不切集
      const targetGate = episodeGate(ep, legacyVip);
      if (targetGate === 'vip_required' && vipGated) {
        setShowUnlockModal(true);
        setUnlockMessage(t('episode.vipRequiredUnlock'));
        return;
      }
      setShowUnlockModal(false);
      if (
        targetGate === 'locked' &&
        isAuth &&
        autoUnlock &&
        (ep.coin ?? 0) > 0 &&
        (userInfo.coin ?? 0) >= (ep.coin ?? 0)
      ) {
        setUnlocking(true);
        try {
          const onSamePage = capturePage();
          const unlocked = await deductCoin(ep._id);
          // 等待扣币时可能已换账号、换剧或离开页面。旧操作不能再导航或提示。
          if (!onSamePage()) return;
          if (!unlocked) {
            showToast(t('episode.unlockFailed'), 'error');
          } else if (idx === currentIndex) {
            // 重选当前集不会切换路由，扣币成功后主动刷新授权和媒体地址。
            await loadVideos({ silent: true });
            return;
          }
        } catch (e) {
          return;
        } finally {
          setUnlocking(false);
        }
      }
      setCurrentIndex(idx);
      replace(
        episodeHref({ _id: seriesId, name: series?.movieSeriesName }, ep.episodeNumber),
        undefined,
        { shallow: true }
      );
    },
    [videos, currentIndex, isAuth, autoUnlock, unlocking, watchingAd, userInfo.coin, deductCoin, loadVideos, replace, seriesId, series?.movieSeriesName, legacyVip, vipGated, showToast, t, capturePage]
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
      showToast(t('common.copied'));
    } catch { showToast(t('common.copyFailed'), 'error'); }
  }, [series?.movieSeriesName, t, showToast]);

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
    <div className="episode-stage overflow-hidden">
      <SeoHead {...seo} title={seo.title || displaySeries?.movieSeriesName || t('navigation.series')} />
      <EpisodePlayerView
        series={displaySeries}
        videos={videos}
        current={current}
        currentIndex={currentIndex}
        loading={loading}
        playableSrc={playableSrc}
        playbackExhausted={playbackStatus === PLAYBACK_STATUS.exhausted}
        onMediaError={handleMediaError}
        fetchFailed={fetchFailed}
        onPlaying={onPlaying}
        onRetry={() => fetchFailed ? loadVideos() : playback.retry()}
        renditions={renditions}
        renditionName={playableSrc && playback.activeName ? playback.activeName : renditionName}
        onSelectRendition={(name) => {
          // 换源前同步抓取当前进度，避免切档后回到 0 秒
          const v = videoRef.current;
          if (v && Number.isFinite(v.currentTime)) resumeRef.current = v.currentTime;
          // 自动降档保留首选项。再次选择首选档时须清掉之前的失败缓存。
          if (name === renditionName && name !== playback.activeName) playback.retry();
          else setRenditionName(name);
        }}
        userInfo={userInfo}
        user={user}
        videoRef={videoRef}
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        onLike={handleLike}
        onToggleList={handleToggleList}
        onShowEpisodes={() => setShowMobileSheet(true)}
        onShowUnlock={() => {
          if (!isAuth || isAnonymous) {
            openLogin(window.location.pathname + window.location.search);
            return;
          }
          // 原版：会员专属直接跳 /account/vip
          if (vipGated) {
            push('/account/vip');
            return;
          }
          setUnlockMessage('');
          setShowUnlockModal(true);
        }}
        onJoinVip={() => {
          if (!isAuth || isAnonymous) {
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
        onTopUp={() => push('/shopping')}
        autoUnlock={autoUnlock}
        onToggleAutoUnlock={toggleAutoUnlock}
        adWatchCount={userInfo.episodeUnlockAds ?? 0}
        maxAdCount={maxAdCount}
        adEnabled={adUnlockEnabled}
        consentNeeded={consentNeeded}
        onAllowAds={allowAds}
        gate={gate}
        nextGate={episodeGate(videos[currentIndex + 1], legacyVip)}
      />
    </div>
  );
}
