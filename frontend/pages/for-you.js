import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useApp } from '../lib/store';
import { useUI } from '../lib/ui';
import { useCollection } from '../lib/collection';
import { assetUrl, episodeHref, fetchForYouFeed, fetchLatestContentPage, fetchReportReasons, fetchVideosForSeries, createReport, likeVideo, fetchRenditions, pickRendition } from '../lib/api';
// L38：与播放页共用同一份 SRT→WebVTT 转换，避免两处副本漂移
import { srtToVtt } from '../lib/subtitle';
// L103：竖屏信息流同样走有界回退（选中档→其它档→原始媒体→直链）
import { PLAYBACK_STATUS, usePlaybackSource } from '../lib/playback-source';

// 复刻原版模块 4505（For You 信息流 / Reels）

// ===== 数据归一化（原版 r / d） =====
// L38：归一化抽到 lib/forYouFeed.js（含字幕字段透传，见 tests/config/for-you-feed-subtitles.test.cjs）
import { normalizeList } from '../lib/forYouFeed';

// ===== 图标（原版内联 SVG） =====
function CloseIcon() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}

function LockIcon({ className = 'w-3 h-3' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor">
      <path d="M12 2a5 5 0 0 0-5 5v3H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V12a2 2 0 0 0-2-2h-1V7a5 5 0 0 0-5-5zm0 2a3 3 0 0 1 3 3v3H9V7a3 3 0 0 1 3-3z" />
    </svg>
  );
}

// ===== 单集网格（原版 b） =====
function EpisodeGrid({ videos, loading, onPick }) {
  const { t } = useApp();
  if (loading) {
    return <p className="text-white/50 text-sm py-8 text-center">{t('common.loading')}</p>;
  }
  if (!videos.length) {
    return <p className="text-white/50 text-sm py-8 text-center">{t('episode.noEpisodes')}</p>;
  }
  return (
    <div className="grid grid-cols-4 sm:grid-cols-5 gap-3">
      {videos.map((v, i) => (
        <button
          key={v._id || i}
          type="button"
          onClick={() => onPick(v, i)}
          className={`py-3 rounded-lg text-sm font-medium flex items-center justify-center gap-1 ${
            v.isLocked ? 'bg-demo-chip text-white/50' : 'bg-white/10 text-white hover:bg-white/15'
          }`}
        >
          {v.isLocked && <LockIcon />}
          {v.episodeNumber ?? i + 1}
        </button>
      ))}
    </div>
  );
}

// ===== 选集弹层（原版 f） =====
function EpisodePicker({ open, onClose, reel, userId }) {
  const { t } = useApp();
  const { push } = useRouter();
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState(null);

  const seriesId = reel?._id || reel?.movieSeriesId;

  useEffect(() => {
    if (!open || !seriesId) return undefined;
    let alive = true;
    setLoading(true);
    setData(null);
    fetchVideosForSeries(seriesId, userId)
      .then((res) => {
        if (!alive) return;
        if (res?.status && res?.data) setData(res.data);
      })
      .catch((e) => console.error('Load episodes failed:', e))
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open, seriesId, userId]);

  if (!open || !reel) return null;

  const list = data?.videos || [];
  const title = data?.movieSeriesName || reel.movieSeriesName || reel.name;
  const desc = data?.movieSeriesDescription || reel.movieSeriesDescription || reel.description;

  const pick = (v) => {
    const ep = v.episodeNumber || 1;
    const path = episodeHref({ _id: seriesId, name: title }, ep);
    onClose();
    push(path);
  };

  return (
    <div className="fixed inset-0 z-[9999]">
      <button type="button" className="absolute inset-0 bg-black/50" aria-label="Close" onClick={onClose} />
      <div
        className="hidden md:flex absolute top-0 right-0 h-full w-full max-w-md bg-[#0b0b0b] flex-col overflow-hidden animate-slideInRight"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="p-6 border-b border-white/10 flex justify-between items-start gap-3">
          <div className="min-w-0">
            <h3 className="text-xl font-bold text-white capitalize line-clamp-2">{title}</h3>
            {desc && <p className="text-white/60 text-sm mt-2 line-clamp-4">{desc}</p>}
          </div>
          <button type="button" onClick={onClose} className="text-white/60 shrink-0">
            <CloseIcon />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-6 main-scrollbar">
          <h4 className="text-sm text-white/50 mb-4">{t('episode.allEpisodes')}</h4>
          <EpisodeGrid videos={list} loading={loading} onPick={pick} />
        </div>
      </div>
      <div
        className="md:hidden absolute bottom-0 left-0 right-0 bg-[#0b0b0b] rounded-t-2xl max-h-[60vh] flex flex-col animate-slideUp"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 pt-5 pb-3 border-b border-white/10 flex justify-between items-start gap-3">
          <div className="min-w-0">
            <h3 className="text-lg font-bold text-white capitalize line-clamp-2">{title}</h3>
            {desc && <p className="text-white/60 text-xs mt-1 line-clamp-2">{desc}</p>}
          </div>
          <button type="button" onClick={onClose} className="text-white/60 shrink-0">
            <CloseIcon />
          </button>
        </div>
        <div className="p-4 overflow-y-auto flex-1 main-scrollbar">
          <EpisodeGrid videos={list} loading={loading} onPick={pick} />
        </div>
      </div>
    </div>
  );
}

// ===== 举报弹层（原版 g） =====
function ReportDialog({ open, onClose, videoId, contentTitle, userId }) {
  const { t, showToast } = useApp();
  const [reasons, setReasons] = useState([]);
  const [active, setActive] = useState(0);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setActive(0);
    setLoading(true);
    fetchReportReasons()
      .then((res) => setReasons(res?.data || []))
      .catch(() => setReasons([]))
      .finally(() => setLoading(false));
  }, [open]);

  if (!open) return null;

  const submit = async () => {
    if (!userId || !videoId) return;
    const reason = reasons[active]?.title;
    if (!reason) return;
    setSubmitting(true);
    showToast(t('forYou.reportSending'), 'default');
    try {
      const res = await createReport({ userId, type: 'video', reportReason: reason, videoId });
      if (res?.status) {
        showToast(t('forYou.reportSuccess'), 'success');
        onClose();
      } else {
        showToast(t('forYou.reportFailed'), 'error');
      }
    } catch (e) {
      showToast(t('forYou.reportFailed'), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[10000] flex items-end md:items-center justify-center">
      <button type="button" className="absolute inset-0 bg-black/60" aria-label={t('common.cancel')} onClick={onClose} />
      <div
        className="relative w-full md:max-w-md bg-[#1a1a1a] rounded-t-2xl md:rounded-2xl p-6 max-h-[80vh] overflow-y-auto animate-slideUp md:animate-scaleIn"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1 bg-white/30 rounded-full mx-auto mb-4 md:hidden" />
        <h3 className="text-white text-lg font-semibold text-center mb-1">{t('forYou.reportTitle')}</h3>
        {contentTitle && (
          <p className="text-white/60 text-sm text-center mb-4 line-clamp-2">{contentTitle}</p>
        )}
        <p className="text-white/80 text-sm mb-3">{t('forYou.reportReason')}</p>
        {loading ? (
          <div className="space-y-2">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-10 bg-white/5 rounded-lg animate-pulse" />
            ))}
          </div>
        ) : (
          <div className="space-y-2 mb-6">
            {reasons.map((r, i) => (
              <button
                key={r._id || i}
                type="button"
                onClick={() => setActive(i)}
                className={`w-full text-left px-4 py-3 rounded-lg border transition-colors ${
                  active === i
                    ? 'border-[#f5315e] bg-[#f5315e]/10 text-white'
                    : 'border-white/10 text-white/80 hover:border-white/30'
                }`}
              >
                {r.title}
              </button>
            ))}
            {!reasons.length && <p className="text-white/50 text-sm text-center py-4">{t('common.loading')}</p>}
          </div>
        )}
        <div className="flex gap-3">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 py-3 rounded-lg border border-white/20 text-white/80 hover:bg-white/5"
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={submitting || loading || !reasons.length}
            className="flex-1 py-3 rounded-lg text-white font-medium disabled:opacity-50"
            style={{ background: 'linear-gradient(90deg,#f5315e,#ff512c)' }}
          >
            {t('forYou.report')}
          </button>
        </div>
      </div>
    </div>
  );
}

// ===== Reel 幻灯片（原版 j） =====
function ReelSlide({
  reel,
  index,
  isActive,
  setRef,
  userId,
  onLike,
  onFav,
  onOpenEpisodes,
  onShare,
  onReport,
  isLiking,
  isAddingToList,
  pushLogin,
}) {
  const videoRef = useRef(null);
  const { t, lang } = useApp();
  const [muted, setMuted] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const video = reel.videos;
  // L86：竖屏信息流按默认最高档播放（不额外增加控件）；拉档失败回退原地址
  const [renditions, setRenditions] = useState([]);
  // L103：档位/凭证/媒体流失败时有界回退；候选用尽后显示最终反馈
  const {
    src,
    status: playbackStatus,
    handleMediaError,
  } = usePlaybackSource({
    videoId: String(video?._id || ''),
    videoUrl: String(video?.videoUrl || ''),
    locked: !!video?.isLocked,
    renditions,
    preferredUrl: pickRendition(renditions)?.url || '',
  });
  const poster = assetUrl(video?.videoImage || reel.thumbnail);
  // L38：优先消费后端新结构 subtitles（已按授权过滤），旧 subtitleUrls 仅兼容回退。
  const subtitleOptions = [];
  const seenSubLangs = new Set();
  for (const raw of Array.isArray(video?.subtitles) ? video.subtitles : []) {
    const code = String(raw?.language || '').trim();
    const value = String(raw?.url || '').trim();
    if (!code || !value || seenSubLangs.has(code)) continue;
    seenSubLangs.add(code);
    subtitleOptions.push({ language: code, url: value });
  }
  const legacySubtitles = video?.subtitleUrls || reel.subtitleUrls || {};
  for (const [code, value] of Object.entries(legacySubtitles)) {
    const url = String(value || '').trim();
    if (!url || seenSubLangs.has(code)) continue;
    seenSubLangs.add(code);
    subtitleOptions.push({ language: code, url });
  }
  const subtitleLangs = subtitleOptions.map((o) => o.language);
  const activeSubLang = subtitleLangs.includes(lang)
    ? lang
    : subtitleLangs.includes('zh')
      ? 'zh'
      : subtitleLangs.includes('en')
        ? 'en'
        : subtitleLangs[0] || null;
  const subtitleUrl = activeSubLang
    ? subtitleOptions.find((o) => o.language === activeSubLang)?.url || null
    : null;
  const [subBlob, setSubBlob] = useState(null);

  // L86：拉取该集已发布的真实档位；未授权/未完成/失败保持空列表，由回退链使用原始地址
  useEffect(() => {
    let alive = true;
    setRenditions([]);
    if (!video?._id || video?.isLocked) return () => { alive = false; };
    (async () => {
      try {
        const list = await fetchRenditions(video._id);
        if (!alive || !list.length) return;
        setRenditions(list);
      } catch (e) {
        // 拉档失败不阻塞播放
      }
    })();
    return () => { alive = false; };
  }, [video?._id, video?.isLocked]);

  // L103：同一 reel 内换源（回退）不清零进度；仅切换 reel 时从头开始
  const lastReelRef = useRef(null);
  const resumeRef = useRef(0);
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return undefined;
    const onTime = () => {
      if (Number.isFinite(el.currentTime) && el.currentTime > 0) {
        resumeRef.current = el.currentTime;
      }
    };
    el.addEventListener('timeupdate', onTime);
    return () => el.removeEventListener('timeupdate', onTime);
  }, []);

  useEffect(() => {
    if (!isActive || !subtitleUrl) {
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
      .catch(() => {
        if (alive) setSubBlob(null);
      });
    return () => {
      alive = false;
      if (blob) URL.revokeObjectURL(blob);
    };
  }, [isActive, subtitleUrl]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !src) return undefined;
    const restore = () => {
      if (resumeRef.current > 0 && Number.isFinite(resumeRef.current)) {
        try {
          el.currentTime = resumeRef.current;
        } catch {
          /* 元数据未就绪时忽略，等待下次 loadedmetadata */
        }
      }
    };
    el.addEventListener('loadedmetadata', restore, { once: true });
    // L103：持续记录播放点，回退换源后恢复到最近位置（仅同一 reel 内）
    const onTime = () => {
      if (el.src && Number.isFinite(el.currentTime) && el.currentTime > 0) {
        resumeRef.current = el.currentTime;
      }
    };
    el.addEventListener('timeupdate', onTime);
    if (isActive) {
      if (lastReelRef.current !== reel._id) {
        lastReelRef.current = reel._id;
        resumeRef.current = 0;
        try {
          el.currentTime = 0;
        } catch {
          /* ignore */
        }
      }
      el.play()
        .then(() => setPlaying(true))
        .catch(() => setPlaying(false));
    } else {
      el.pause();
      setPlaying(false);
      setProgress(0);
    }
    return () => {
      el.removeEventListener('loadedmetadata', restore);
      el.removeEventListener('timeupdate', onTime);
    };
  }, [isActive, src, reel._id]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return undefined;
    const onTime = () => {
      if (!el.duration || Number.isNaN(el.duration)) return;
      setProgress((el.currentTime / el.duration) * 100);
    };
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    el.addEventListener('timeupdate', onTime);
    el.addEventListener('play', onPlay);
    el.addEventListener('pause', onPause);
    return () => {
      el.removeEventListener('timeupdate', onTime);
      el.removeEventListener('play', onPlay);
      el.removeEventListener('pause', onPause);
    };
  }, []);

  const guard = (fn) => () => {
    if (!userId) {
      pushLogin('/for-you');
      return;
    }
    fn();
  };

  const isLiked = video?.isLike;
  const isFav = reel.isAddedList;

  return (
    <div ref={setRef(index)} data-index={index} className="reel-slide">
      <div className="reel-frame relative bg-black">
        <div className="absolute bottom-0 left-0 right-0 z-30 h-[3px] bg-white/20">
          <div
            className="h-full bg-white transition-[width] duration-150"
            style={{ width: `${Math.min(100, Math.max(0, progress))}%` }}
          />
        </div>

        {src ? (
          <video
            ref={videoRef}
            crossOrigin="anonymous"
            src={src}
            poster={poster}
            className="h-full w-full object-cover md:object-contain"
            loop
            playsInline
            muted={muted}
            onError={handleMediaError}
            onClick={() => {
              const el = videoRef.current;
              if (!el) return;
              if (el.paused) {
                el.play()
                  .then(() => setPlaying(true))
                  .catch(() => {});
              } else {
                el.pause();
                setPlaying(false);
              }
            }}
          >
            {subBlob && <track kind="subtitles" src={subBlob} srcLang={activeSubLang} default />}
          </video>
        ) : (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img src={poster} alt={reel.movieSeriesName || reel.name} className="h-full w-full object-cover" />
        )}

        {!playing && src && (
          <div className="absolute inset-0 flex items-center justify-center z-20 pointer-events-none">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/assets/images/playCircle.svg" alt="" className="w-16 h-16" />
          </div>
        )}

        {/* L103：候选全部不可用时的最终反馈 */}
        {playbackStatus === PLAYBACK_STATUS.exhausted && (
          <div
            data-playback-status="exhausted"
            className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-30 rounded bg-black/70 px-4 py-2 text-sm text-white"
          >
            {t('playback.unavailable')}
          </div>
        )}

        <div className="absolute right-3 bottom-[20%] flex flex-col justify-center gap-4 z-30">
          <button
            type="button"
            onClick={guard(() => onLike(reel._id, video?._id))}
            className="reel-btn"
            aria-label="Like"
            disabled={isLiking}
          >
            {isLiking ? (
              <div className="animate-spin rounded-full h-5 w-5 border-t border-white" />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={isLiked ? '/assets/images/likeFill.png' : '/assets/images/like.png'} alt="" className="w-6 h-6" />
            )}
          </button>
          <button
            type="button"
            aria-pressed={isFav}
            onClick={guard(() => onFav(reel._id))}
            className="reel-btn"
            aria-label="Favourite"
            disabled={isAddingToList}
          >
            {isAddingToList ? (
              <div className="animate-spin rounded-full h-5 w-5 border-t border-white" />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={isFav ? '/assets/images/fav.png' : '/assets/images/unfav.png'} alt="" className="w-6 h-6" />
            )}
          </button>
          <button type="button" onClick={() => onOpenEpisodes(reel)} className="reel-btn" aria-label="Episodes">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/assets/images/epiList.png" alt="" className="w-6 h-6" />
          </button>
          <button type="button" onClick={() => onShare(reel)} className="reel-btn" aria-label="Share">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/assets/images/share.png" alt="" className="w-6 h-6" />
          </button>
          <button
            type="button"
            onClick={guard(() => onReport(reel))}
            className="reel-btn"
            aria-label={t('forYou.report')}
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2">
              <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" />
              <line x1="4" y1="22" x2="4" y2="15" />
            </svg>
          </button>
          <button
            type="button"
            onClick={() => setMuted((m) => !m)}
            className="reel-btn"
            aria-label={muted ? 'Unmute' : 'Mute'}
          >
            {muted ? (
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2">
                <path d="M11 5 6 9H2v6h4l5 4V5Z" />
                <line x1="22" y1="9" x2="16" y2="15" />
                <line x1="16" y1="9" x2="22" y2="15" />
              </svg>
            ) : (
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2">
                <path d="M11 5 6 9H2v6h4l5 4V5Z" />
                <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
              </svg>
            )}
          </button>
        </div>

        <div className="absolute bottom-0 left-0 right-0 p-4 bg-gradient-to-t from-black/90 z-20">
          <h3 className="text-white text-lg font-semibold capitalize line-clamp-2">
            {reel.movieSeriesName || reel.name}
          </h3>
          {(reel.movieSeriesDescription || reel.description) && (
            <p className="text-white/80 text-sm mt-1 line-clamp-3">
              {reel.movieSeriesDescription || reel.description}
            </p>
          )}
          <div className="mt-3 flex items-center gap-2">
            <button
              type="button"
              onClick={() => onOpenEpisodes(reel)}
              className="group flex items-center gap-2 text-white px-10 py-3 rounded-lg text-sm md:text-base hover:brightness-110 transition-all duration-300 transform hover:scale-105"
              style={{ background: 'linear-gradient(90deg,#f5315e,#f5315e,#ff512c)' }}
            >
              {t('profile.watchFullDrama')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ===== 信息流（原版 w） =====
function ReelsFeed({ items, loading, loadingMore, onLoadMore, hasMore, onItemChange }) {
  const router = useRouter();
  const { push } = router;
  const { t, user, showToast } = useApp();
  const { openLogin } = useUI();
  const userId = user?._id || null;

  const refs = useRef([]);
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => (b.intersectionRatio || 0) - (a.intersectionRatio || 0))[0];
        if (visible) setActiveIndex(Number(visible.target.dataset.index));
      },
      { threshold: 0.6 }
    );
    refs.current.forEach((el) => el && observer.observe(el));
    return () => observer.disconnect();
  }, [items.length]);

  const setRef = useCallback((i) => (el) => {
    refs.current[i] = el;
  }, []);

  const [liking, setLiking] = useState(false);
  const collection = useCollection();
  const [episodesOpen, setEpisodesOpen] = useState(false);
  const [activeReel, setActiveReel] = useState(null);
  const [reportOpen, setReportOpen] = useState(false);
  const [reportReel, setReportReel] = useState(null);

  useEffect(() => {
    if (activeIndex >= Math.max(0, items.length - 2) && hasMore && !loading && !loadingMore) {
      onLoadMore && onLoadMore();
    }
  }, [activeIndex, items.length, hasMore, loading, loadingMore, onLoadMore]);

  const handleLike = async (reelId, videoId) => {
    if (!userId || !videoId) return;
    setLiking(true);
    try {
      await likeVideo(userId, videoId);
      onItemChange && onItemChange(reelId, (r) => ({
        ...r,
        videos: r.videos ? { ...r.videos, isLike: !r.videos.isLike } : r.videos,
      }));
    } catch (e) {
      console.error('Like failed:', e);
    } finally {
      setLiking(false);
    }
  };

  const handleFav = (reelId) => {
    const reel = items.find((item) => item._id === reelId);
    return collection.toggle({
      _id: reelId, name: reel?.movieSeriesName || reel?.name, thumbnail: reel?.movieSeriesThumbnail,
    });
  };

  const openEpisodes = (reel) => {
    setActiveReel(reel);
    setEpisodesOpen(true);
  };

  const openReport = (reel) => {
    setReportReel(reel);
    setReportOpen(true);
  };

  const share = async (reel) => {
    const title = reel.movieSeriesName || reel.name;
    const text = reel.movieSeriesDescription || reel.description || title;
    const url = window.location.origin + (reel.episodePath || '/for-you');
    try {
      if (navigator.share) {
        await navigator.share({ title, text, url });
      } else if (navigator.clipboard) {
        await navigator.clipboard.writeText(url);
        showToast(t('common.copied'), 'success');
      }
    } catch (e) {
      if (e?.name !== 'AbortError') console.error('Share failed:', e);
    }
  };

  if (loading && !items.length) {
    return (
      <main className="reels-root">
        <div className="reels-container flex items-center justify-center">
          <p className="text-white/50 text-sm">{t('common.loading')}</p>
        </div>
      </main>
    );
  }

  if (!items.length) {
    return (
      <main className="reels-root">
        <div className="reels-container flex items-center justify-center px-6 text-center">
          <p className="text-white/50">{t('forYou.empty')}</p>
        </div>
      </main>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => push('/')}
        className="hidden md:flex fixed top-4 left-4 z-[9999] p-2 rounded-full bg-black/60 backdrop-blur border border-white/20 text-white text-lg hover:bg-black/80"
        aria-label={t('common.back')}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M19 12H5M12 19l-7-7 7-7" />
        </svg>
      </button>
      <main className="reels-root">
        {/* 线上实测（2026-11-14）：原版 /for-you 顶栏是「推荐 / 收藏」标签 + 右侧搜索，无返回键 */}
        <nav className="feedtop md:hidden" aria-label="为你推荐">
          <Link
            href="/for-you"
            className={`feedtop__tab ${router.pathname === '/for-you' ? 'is-on' : ''}`}
            aria-current={router.pathname === '/for-you' ? 'page' : undefined}
          >
            {t('forYou.tabRecommend')}
          </Link>
          <Link href="/my-list" className="feedtop__tab">
            {t('forYou.tabSaved')}
          </Link>
          <Link href="/search" className="feedtop__search" aria-label={t('nav.search')}>
            <svg className="feedtop__ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
              <circle cx="11" cy="11" r="8"></circle>
              <path d="m21 21-4.3-4.3" strokeLinecap="round"></path>
            </svg>
          </Link>
        </nav>
        <div className="reels-container">
          {items.map((reel, i) => (
            <ReelSlide
              key={reel._id}
              reel={{ ...reel, isAddedList: collection.saved(reel._id) }}
              index={i}
              isActive={i === activeIndex}
              setRef={setRef}
              userId={userId}
              onLike={handleLike}
              onFav={handleFav}
              onOpenEpisodes={openEpisodes}
              onShare={share}
              onReport={openReport}
              isLiking={liking}
              isAddingToList={collection.loading || collection.busy(reel._id)}
              pushLogin={openLogin}
            />
          ))}
          {loadingMore && [0, 1, 2].map((i) => (
            <div key={`sk-${i}`} className="reel-slide reel-slide--skeleton animate-pulse bg-white/5" />
          ))}
        </div>
      </main>
      <EpisodePicker
        open={episodesOpen}
        onClose={() => setEpisodesOpen(false)}
        reel={activeReel}
        userId={userId}
      />
      <ReportDialog
        open={reportOpen}
        onClose={() => setReportOpen(false)}
        videoId={reportReel?.videos?._id || reportReel?._id}
        contentTitle={reportReel?.movieSeriesName || reportReel?.name}
        userId={userId}
      />
    </>
  );
}

// ===== 页面（原版 N） =====
export default function ForYouPage() {
  const { user, isAuth } = useApp();
  const [raw, setRaw] = useState([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

  const userId = isAuth && user?._id ? user._id : null;

  const load = useCallback(
    async (start, append) => {
      if (append) setLoadingMore(true);
      else setLoading(true);
      try {
        if (userId) {
          const res = await fetchForYouFeed(start, 5, userId);
          if (res?.status) {
            const list = res.data || [];
            setRaw((prev) => (append ? [...prev, ...list] : list));
            setTotal(res.totalResults ?? res.total ?? list.length);
            // 对齐原版：接口不返回总数，按“当页是否满”推断是否还有下一页
            setHasMore(list.length >= 5);
            setPage(start);
            return;
          }
        }
        // 对齐原版：/for-you 未登录时调用 fetchLatestContentForUser 取「最新内容」列表
        const res = await fetchLatestContentPage(1, userId || '', 50);
        const list = res?.rows || (res?.status && res.videos ? res.videos : []);
        setRaw(list);
        setTotal(res?.total ?? list.length);
        setHasMore(!!userId && list.length >= 50);
        setPage(1);
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [userId]
  );

  useEffect(() => {
    setRaw([]);
    setPage(1);
    setTotal(0);
    setHasMore(false);
    load(1, false);
  }, [load]);

  const items = normalizeList(raw);
  const handleLoadMore = useCallback(() => {
    if (!hasMore || loadingMore || loading) return;
    load(page + 1, true);
  }, [hasMore, loadingMore, loading, load, page]);

  const handleItemChange = useCallback((reelId, updater) => {
    setRaw((prev) =>
      prev.map((item) => {
        const id = item._id || item.movieSeriesDetails?._id;
        if (id !== reelId) return item;
        const before = normalizeList([item])[0];
        const first = Array.isArray(item.videos) ? item.videos[0] : item.videos;
        const after = updater(before);
        if (after.videos && first) {
          return {
            ...item,
            isAddedList: after.isAddedList,
            videos: Array.isArray(item.videos)
              ? [{ ...first, isLike: after.videos.isLike }]
              : { ...first, isLike: after.videos.isLike },
          };
        }
        return { ...item, isAddedList: after.isAddedList };
      })
    );
  }, []);

  return (
    <ReelsFeed
      items={items}
      loading={loading}
      loadingMore={loadingMore}
      onLoadMore={handleLoadMore}
      hasMore={hasMore}
      onItemChange={handleItemChange}
    />
  );
}
