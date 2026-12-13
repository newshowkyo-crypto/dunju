import { trackAnalytics } from '../lib/analytics';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useApp } from '../lib/store';
import { useUI } from '../lib/ui';
import useDialog from '../lib/useDialog';
import { useCollection } from '../lib/collection';
import { assetUrl, episodeHref, fetchForYouFeed, fetchReportReasons, fetchVideosForSeries, createReport, likeOrDislike, fetchRenditions, pickRendition } from '../lib/api';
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
          aria-label={t('episode.label') + ' ' + v.episodeNumber + (v.isLocked ? ' · ' + t('episode.locked') : '')}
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

function EpisodePicker({ onClose, reel, userId }) {
  const { t } = useApp();
  const router = useRouter();
  const dialog = useDialog(true);
  const [reload, setReload] = useState(0);
  const [data, setData] = useState(null);
  const seriesId = reel._id;

  useEffect(() => {
    let alive = true;
    setData(null);
    fetchVideosForSeries(seriesId, userId)
      .then((res) => { if (alive) setData(res?.status && res.data ? res.data : false); })
      .catch(() => { if (alive) setData(false); });
    return () => { alive = false; };
  }, [seriesId, userId, reload]);

  const list = (data?.videos || []).filter((v) => v.episodeNumber > 0);
  const title = data?.localized?.name || reel.movieSeriesName;
  const pick = (v) => {
    onClose();
    router.push(episodeHref({ _id: seriesId, name: title }, v.episodeNumber));
  };

  return (
    <dialog ref={dialog} className="episode-dialog feed-dialog" onCancel={onClose}
      aria-labelledby="feed-episodes-title" onClick={(e) => { if (e.target === dialog.current) onClose(); }}>
      <section>
        <header>
          <h2 id="feed-episodes-title">{t('episode.allEpisodes')}</h2>
          <button onClick={onClose} aria-label={t('common.cancel')}><CloseIcon /></button>
        </header>
        <p dir="auto">{title}</p>
        {data === false ? <button className="feed-retry" onClick={() => setReload((v) => v + 1)}>{t('common.retry')}</button>
          : <EpisodeGrid videos={list} loading={data === null} onPick={pick} />}
      </section>
    </dialog>
  );
}

function ReportDialog({ onClose, videoId, contentTitle, userId }) {
  const { t, showToast } = useApp();
  const dialog = useDialog(true);
  const [reasons, setReasons] = useState(null);
  const [active, setActive] = useState('');
  const [details, setDetails] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const reason = [active, details.trim()].filter(Boolean).join(' · ');

  useEffect(() => {
    let alive = true;
    setReasons(null);
    fetchReportReasons()
      .then((res) => {
        if (alive) setReasons(res?.status && Array.isArray(res.data)
          ? res.data.filter((v) => v.title?.trim() && v.title.length <= 500) : false);
      })
      .catch(() => { if (alive) setReasons(false); });
    return () => { alive = false; };
  }, [revision]);

  const submit = async (e) => {
    e.preventDefault();
    if (!userId || !videoId || !reason || submitting) return;
    setSubmitting(true);
    setFailed(false);
    try {
      const res = await createReport({ userId, type: 'video', reportReason: reason, videoId });
      if (!res?.status || !res.data?.reportId) throw Error();
      onClose();
      showToast(t('forYou.reportSuccess'), 'success');
    } catch {
      setFailed(true);
      setSubmitting(false);
    }
  };

  return (
    <dialog ref={dialog} className="episode-dialog feed-dialog" aria-labelledby="feed-report-title"
      onCancel={(e) => submitting ? e.preventDefault() : onClose()}
      onClick={(e) => { if (!submitting && e.target === dialog.current) onClose(); }}>
      <form onSubmit={submit}>
        <header>
          <h2 id="feed-report-title">{t('forYou.reportTitle')}</h2>
          <button type="button" aria-label={t('common.cancel')} onClick={onClose} disabled={submitting}><CloseIcon /></button>
        </header>
        <p dir="auto">{contentTitle}</p>
        <fieldset disabled={submitting}>
          <legend>{t('forYou.reportReason')}</legend>
          {reasons === null ? <p role="status">{t('common.loading')}</p> : reasons === false ?
            <button className="feed-retry" type="button" onClick={() => setRevision((v) => v + 1)}>
              {t('common.retry')}
            </button> : reasons.map((r) => (
              <button key={r._id} type="button" className="feed-reason" dir="auto" aria-pressed={active === r.title}
                onClick={() => { setActive(active === r.title ? '' : r.title); setFailed(false); }}>
                {r.title}
              </button>
            ))}
          <label>{t('forYou.describe')}
            <textarea rows={3} dir="auto" maxLength={500} value={details}
              onChange={(e) => { setDetails(e.target.value); setFailed(false); }} />
          </label>
          <small role={reason.length > 500 ? 'alert' : undefined}><bdi dir="ltr">{reason.length} / 500</bdi></small>
        </fieldset>
        {failed && <p role="alert">{t('forYou.reportFailed')}</p>}
        <button className="feed-submit" type="submit" disabled={submitting || !reason || reason.length > 500}>
          {submitting ? t('forYou.reportSending') : t('forYou.report')}
        </button>
      </form>
    </dialog>
  );
}

function ReelSlide({
  reel,
  index,
  isActive,
  covered,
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
  const [pauseRequested, setPauseRequested] = useState(false);
  const [posterFailed, setPosterFailed] = useState(false);
  const [guestFailed, setGuestFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const resumeRef = useRef(0);
  const played = useRef(false);
  // L103：档位/凭证/媒体流失败时有界回退；候选用尽后显示最终反馈
  const {
    src: stream,
    retry,
    status: playbackStatus,
    handleMediaError,
  } = usePlaybackSource({
    videoId: String(video?._id || ''),
    videoUrl: String(video?.videoUrl || ''),
    locked: !isActive || !userId || !!video?.isLocked,
    renditions,
    preferredUrl: pickRendition(renditions)?.url || '',
  });
  const src = userId ? stream : isActive && !video?.isLocked && !guestFailed ? assetUrl(video?.videoUrl) : '';
  const exhausted = guestFailed || playbackStatus === PLAYBACK_STATUS.exhausted
    || (!video?.isLocked && !video?.videoUrl && !renditions.length);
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
    if (!isActive || !userId || !video?._id || video?.isLocked) return () => { alive = false; };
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
  }, [video?._id, video?.isLocked, userId, isActive, reload]);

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
    if (!el || !src || !isActive) return;
    if (covered || pauseRequested) {
      el.pause();
    } else {
      el.play().catch(() => { if (videoRef.current === el) setPlaying(false); });
    }
    return () => el.pause();
  }, [src, covered, pauseRequested, isActive]);

  const togglePlayback = () => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) {
      setPauseRequested(false);
      el.play().catch(() => setPlaying(false));
    } else {
      setPauseRequested(true);
      el.pause();
    }
  };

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
    <div ref={setRef(index)} data-index={index} className="reel-slide" inert={isActive ? undefined : ''} aria-hidden={!isActive}>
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
            poster={poster || undefined}
            className="h-full w-full object-cover md:object-contain"
            loop
            playsInline
            muted={muted}
            onError={userId ? handleMediaError : () => setGuestFailed(true)}
            onPlaying={(e) => {
              setPlaying(true);
              if (isActive && !covered && !played.current && e.currentTarget.readyState >= 2) {
                played.current = true;
                void trackAnalytics('play');
              }
            }}
            onPause={() => setPlaying(false)}
            onLoadedMetadata={(e) => {
              if (resumeRef.current > 0 && resumeRef.current < e.currentTarget.duration) {
                e.currentTarget.currentTime = resumeRef.current;
              }
            }}
            onTimeUpdate={(e) => {
              const el = e.currentTarget;
              if (el.duration > 0 && el.currentTime > 0) {
                resumeRef.current = el.currentTime;
                setProgress(el.currentTime / el.duration * 100);
              }
            }}
          >
            {subBlob && <track kind="subtitles" src={subBlob} srcLang={activeSubLang} default />}
          </video>
        ) : poster && !posterFailed ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={poster} loading="lazy" onError={() => setPosterFailed(true)} alt="" className="h-full w-full object-cover" />
        ) : null}
        {src && <button type="button" className="feed-play" aria-label={playing ? t('forYou.pause') : t('forYou.play')}
          onClick={togglePlayback}>
          {!playing && <svg viewBox="0 0 48 48" width="58" height="58" aria-hidden="true">
            <circle cx="24" cy="24" r="23" fill="#0008" stroke="#fffc" />
            <path d="M19 14L34 24 19 34Z" fill="white" />
          </svg>}
        </button>}
        {isActive && video?.isLocked ? <Link className="feed-status" href={reel.episodePath}>
          <LockIcon className="w-5 h-5" />{t('episode.locked')}
        </Link> : isActive && exhausted && (
          <div className="feed-status" data-playback-status="exhausted" role="alert">
            {t('playback.unavailable')}
            <button className="feed-retry" onClick={() => {
              if (userId) retry();
              setReload((v) => v + 1);
              setGuestFailed(false);
            }}>{t('common.retry')}</button>
          </div>
        )}
        <div className="feed-tools">
          <button
            type="button"
            onClick={guard(() => onLike(reel._id, video?._id))}
            className="reel-btn"
            aria-label={t('episode.like')}
            aria-pressed={!!isLiked}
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
            aria-label={t('home.save')}
            disabled={isAddingToList}
          >
            {isAddingToList ? (
              <div className="animate-spin rounded-full h-5 w-5 border-t border-white" />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={isFav ? '/assets/images/fav.png' : '/assets/images/unfav.png'} alt="" className="w-6 h-6" />
            )}
          </button>
          <button type="button" onClick={() => onOpenEpisodes(reel)} className="reel-btn" aria-label={t('episode.allEpisodes')}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/assets/images/epiList.png" alt="" className="w-6 h-6" />
          </button>
          <button type="button" onClick={() => onShare(reel)} className="reel-btn" aria-label={t('episode.share')}>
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
            aria-label={muted ? t('forYou.unmute') : t('forYou.mute')}
            disabled={!src}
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

        <div className="feed-info">
          <Link href={'/series/' + reel._id} prefetch={false} dir="auto">{reel.movieSeriesName || reel.name}</Link>
          {reel.description && <p dir="auto">{reel.description}</p>}
          <Link className="feed-watch" prefetch={false} href={reel.episodePath}>
            <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M3 1L15 8 3 15Z" fill="currentColor" /></svg>
            {t('profile.watchFullDrama')}
          </Link>
        </div>
      </div>
    </div>
  );
}

function ReelsFeed({ items, loading, loadingMore, onLoadMore, hasMore, failed, onItemChange }) {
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
          .filter((e) => e.isIntersecting && e.intersectionRatio >= 0.6)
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
    if (activeIndex >= Math.max(0, items.length - 2) && hasMore && !failed && !loading && !loadingMore) {
      onLoadMore && onLoadMore();
    }
  }, [activeIndex, items.length, hasMore, failed, loading, loadingMore, onLoadMore]);

  const handleLike = async (reelId, videoId) => {
    if (!userId || !videoId) return;
    setLiking(true);
    try {
      const current = items.find((v) => v._id === reelId)?.videos?.isLike;
      const res = await likeOrDislike(videoId, !current);
      if (!res.status || typeof res.data?.isLike !== 'boolean') throw Error();
      onItemChange && onItemChange(reelId, (r) => ({
        ...r,
        videos: r.videos ? { ...r.videos, isLike: res.data.isLike } : r.videos,
      }));
    } catch (e) {
      showToast(t('forYou.likeFailed'), 'error');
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
    const url = window.location.origin + (router.locale && router.locale !== router.defaultLocale ? '/' + router.locale : '') + (reel.episodePath || '/for-you');
    try {
      if (navigator.share) {
        await navigator.share({ title, text, url });
      } else {
        await navigator.clipboard.writeText(url);
        showToast(t('common.copied'), 'success');
      }
    } catch (e) {
      if (e?.name !== 'AbortError') showToast(t('common.copyFailed'), 'error');
    }
  };

  if (!items.length) {
    return (
      <section className="reels-root feed-empty">
        <h1>{t('forYou.title')}</h1>
        <p role={failed ? 'alert' : 'status'}>
          {failed ? t('forYou.unavailable') : loading ? t('common.loading') : t('forYou.empty')}
        </p>
        {failed && <button className="feed-retry" onClick={onLoadMore}>{t('common.retry')}</button>}
        {!loading && <Link href="/">{t('common.backHome')}</Link>}
      </section>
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
      <section className="reels-root" aria-label={t('forYou.title')}>
        {/* 线上实测（2026-11-14）：原版 /for-you 顶栏是「推荐 / 收藏」标签 + 右侧搜索，无返回键 */}
        <nav className="feedtop md:hidden" aria-label={t('forYou.title')}>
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
              covered={episodesOpen || reportOpen}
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
          {loadingMore && <span className="feed-progress" role="status">{t('common.loading')}</span>}
          {failed && <button className="feed-progress feed-retry" onClick={onLoadMore}>{t('common.retry')}</button>}
        </div>
      </section>
      {episodesOpen && <EpisodePicker onClose={() => setEpisodesOpen(false)} reel={activeReel} userId={userId} />}
      {reportOpen && <ReportDialog onClose={() => setReportOpen(false)} videoId={reportReel.videos._id}
        contentTitle={reportReel.movieSeriesName || reportReel.name} userId={userId} />}
    </>
  );
}

function FeedPage({ userId }) {
  const [items, setItems] = useState([]);
  const [next, setNext] = useState(1);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const request = useRef(0);
  const load = useCallback(async (start) => {
    if (!start) return;
    const id = ++request.current;
    setLoading(true);
    setFailed(false);
    try {
      const res = await fetchForYouFeed(start, 5, userId);
      if (id !== request.current) return;
      if (!res?.status || !Array.isArray(res.data)) throw Error();
      const rows = normalizeList(res.data);
      setItems((prev) => {
        const known = new Set(prev.map((v) => v._id));
        return [...prev, ...rows.filter((v) => !known.has(v._id))];
      });
      setNext(res.nextStart === undefined ? (res.data.length === 5 ? start + 5 : null) : res.nextStart);
    } catch {
      if (id === request.current) setFailed(true);
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [userId]);
  useEffect(() => {
    load(1);
    return () => { request.current += 1; };
  }, [load]);
  const loadMore = useCallback(() => { if (!loading) load(next); }, [loading, load, next]);
  const change = useCallback((id, update) => {
    setItems((prev) => prev.map((item) => item._id === id ? update(item) : item));
  }, []);

  return <ReelsFeed items={items} loading={loading && !items.length} loadingMore={loading && !!items.length}
    failed={failed} onLoadMore={loadMore} hasMore={!!next} onItemChange={change} />;
}

export default function ForYouPage() {
  const { user, lang, mounted, t } = useApp();
  if (!mounted) return <section className="reels-root feed-empty" role="status">{t('common.loading')}</section>;
  const id = user?._id || '';
  return <><h1 className="sr-only">{t('forYou.title')}</h1><FeedPage key={id + ':' + lang} userId={id} /></>;
}
