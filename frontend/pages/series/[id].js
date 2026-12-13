import { trackAnalytics } from '../../lib/analytics';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import Link from 'next/link';
import { useApp } from '../../lib/store';
import { DEFAULT_LOCALE } from '../../lib/locale';
import { useCollection } from '../../lib/collection';
import { useUI } from '../../lib/ui';
import { Cover, displayMovie } from '../../components/MovieCard';
import SeoHead from '../../components/SeoHead';
// L40：SSR 元数据与首屏数据预取
import {
  resolvePublishPolicy,
  buildCanonical,
  buildHreflangAlternates,
} from '../../lib/site-meta';
import { fetchServerJsonResult, absoluteAssetUrl } from '../../lib/server-fetch';
import {
  assetUrl,
  episodeHref,
  fetchVideosForSeries,
  fetchTrendingPage,
  likeOrDislike,
  isPrivateMediaPath,
  fetchMediaStreamUrl,
} from '../../lib/api';

function BackIcon({ className = 'sd__ico' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
      <path d="m12 19-7-7 7-7" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M19 12H5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function ShareIcon({ className = 'sd__ico' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
      <circle cx="18" cy="5" r="3" />
      <circle cx="6" cy="12" r="3" />
      <circle cx="18" cy="19" r="3" />
      <line x1="8.59" x2="15.42" y1="13.51" y2="17.49" />
      <line x1="15.41" x2="8.59" y1="6.51" y2="10.49" />
    </svg>
  );
}

function PlayIcon({ className = 'sd__ico sd__ico--fill' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      <polygon points="6 3 20 12 6 21 6 3" />
    </svg>
  );
}

function PlusIcon({ className = 'sd__ico sd__ico--lg' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
      <path d="M5 12h14" strokeLinecap="round" />
      <path d="M12 5v14" strokeLinecap="round" />
    </svg>
  );
}

function CheckIcon({ className = 'sd__ico sd__ico--lg' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
      <path d="M20 6 9 17l-5-5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function ThumbIcon({ className = 'sd__ico sd__ico--lg' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
      <path d="M7 10v12" />
      <path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" />
    </svg>
  );
}

function VipIcon({ className = 'sd__ico sd__ico--sm' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294z" />
      <path d="M5 21h14" />
    </svg>
  );
}

function LockIcon({ className = 'sd__ico sd__ico--sm' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
      <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </svg>
  );
}

const TABS = [
  { id: 'eps', labelKey: 'seriesDetail.episodes' },
  { id: 'sim', labelKey: 'seriesDetail.similar' },
];

function SeriesDetail({ seriesId, showToast, initialSeries }) {
  const router = useRouter();
  const { t, user, isAuth } = useApp();
  const { openLogin } = useUI();
  const request = useRef(0);

  // L40：服务端预取结果作为首帧数据，避免 SSR HTML 为空、浏览器二次拉取闪烁。
  const [series, setSeries] = useState(initialSeries || null);
  const [loading, setLoading] = useState(!initialSeries);
  const [tab, setTab] = useState('eps');
  const [preview, setPreview] = useState(null);
  const [failed, setFailed] = useState(false);
  const [liking, setLiking] = useState(false);
  const collection = useCollection();
  const addedToList = collection.saved(seriesId);
  const [liked, setLiked] = useState(false);
  const [similar, setSimilar] = useState([]);

  const videos = useMemo(() => (series?.videos || []).filter((ep) => ep.episodeNumber > 0), [series]);
  // L40：展示层改用本地化字段（回退到旧标量键），SSR HTML 即包含当前语言内容。
  const seriesName = series?.localized?.name || series?.movieSeriesName || '';
  const thumbnail = series?.localized?.thumbnail || series?.movieSeriesThumbnail || '';
  const description =
    series?.localized?.description || series?.movieSeriesDescription || '';
  const vipGated = videos.some((v) => v.playbackStatus === 'vip_required');
  const heroVideo = videos.find((v) => !v.isLocked && v.videoUrl) || videos[0];
  const freeCount = videos.filter((v) => v.playbackStatus === 'free_preview').length;
  const allowed = videos.some((v) => ['free_preview', 'unlocked', 'allowed', 'locked', 'vip_required'].includes(v.playbackStatus));
  const available = allowed || videos.some((v) => !v.isLocked && v.videoUrl);
  const canPreview = heroVideo?.videoUrl && !heroVideo.isLocked;
  const previewUrl = canPreview && preview?.id === heroVideo._id ? preview.url : '';

  const loadSeries = useCallback(async () => {
    if (!seriesId) return;
    const seq = ++request.current;
    setFailed(false);
    try {
      const res = await fetchVideosForSeries(seriesId, user?._id);
      if (seq !== request.current) return;
      if (!res?.status) throw new Error();
      setSeries(res.data);
    } catch {
      if (seq === request.current) setFailed(true);
    } finally {
      if (seq === request.current) setLoading(false);
    }
  }, [seriesId, user?._id]);

  useEffect(() => {
    loadSeries();
    return () => { request.current += 1; };
  }, [loadSeries]);

  useEffect(() => {
    setLiked(!!heroVideo?.isLike);
  }, [heroVideo?._id, heroVideo?.isLike]);

  useEffect(() => {
    let alive = true;
    fetchTrendingPage(1).then(({ rows }) => {
      if (alive) setSimilar(rows.filter((r) => r._id !== seriesId).map(displayMovie).slice(0, 9));
    }).catch(() => { if (alive) setSimilar([]); });
    return () => { alive = false; };
  }, [seriesId]);

  const previewEpisode = async () => {
    if (!canPreview) return;
    const { videoUrl, _id } = heroVideo;
    setPreview({ id: _id, loading: true });
    const src = user?._id && isPrivateMediaPath(videoUrl) ? await fetchMediaStreamUrl(videoUrl) : assetUrl(videoUrl);
    if (src) setPreview({ id: _id, url: src });
    else {
      setPreview(null);
      showToast(t('content.loadFailed'), 'error');
    }
  };

  const back = () => window.history.length > 1 ? router.back() : router.push('/genres');

  const play = useCallback(
    (ep = 1) => {
      router.push(episodeHref({ _id: seriesId, name: seriesName, movieSeriesName: seriesName }, ep));
    },
    [router, seriesId, seriesName]
  );

  const share = useCallback(async () => {
    // L33：分享地址跟随当前标准地区前缀（默认 zh-CN 保持无前缀）。
    const prefix = router.locale && router.locale !== DEFAULT_LOCALE ? `/${router.locale}` : '';
    const url = window.location.origin + `${prefix}/series/${seriesId}`;
    try {
      if (navigator.share) {
        await navigator.share({ title: seriesName || t('appName'), text: description || seriesName, url });
      } else if (url) {
        await navigator.clipboard.writeText(url);
        showToast(t('common.copied'));
      }
    } catch (err) {
      if (err.name !== 'AbortError') showToast(t('common.copyFailed'), 'error');
    }
  }, [router, seriesId, seriesName, description, t, showToast]);

  const toggleList = () => collection.toggle({ _id: seriesId, name: seriesName, thumbnail });

  const toggleLike = useCallback(async () => {
    if (!isAuth || !user?._id) {
      openLogin(window.location.pathname + window.location.search);
      return;
    }
    if (!heroVideo?._id || liking) return;
    setLiking(true);
    try {
      const result = await likeOrDislike(heroVideo._id, !liked);
      if (!result?.status) throw new Error();
      setLiked(result.data.isLike);
    } catch {
      showToast(t('content.loadFailed'), 'error');
    } finally {
      setLiking(false);
    }
  }, [isAuth, user?._id, openLogin, heroVideo?._id, liking, liked, t, showToast]);

  if (loading) {
    return (
      <div className="sd">
        <div className="sd__loading">{t('common.loading')}</div>
      </div>
    );
  }

  if (!series) {
    return (
      <div className="sd">
        <header className="mbar">
          <button type="button" className="sd__iconbtn" aria-label={t('common.back')} onClick={back}>
            <BackIcon />
          </button>
          <span className="mbar__t">{t('seriesDetail.title')}</span>
        </header>
        <div className="emptybox" style={{ paddingTop: 96 }}>
          <p>{t(failed ? 'content.loadFailed' : 'seriesDetail.notFound')}</p>
          {failed && <button onClick={loadSeries}>{t('common.retry')}</button>}
          <Link href="/new" className="newhot__cta">
            {t('nav.newHot')}
          </Link>
        </div>
      </div>
    );
  }


  return (
    <div className="sd">
      <header className="mbar">
        <button type="button" className="sd__iconbtn" aria-label={t('common.back')} onClick={back}>
          <BackIcon />
        </button>
        <span className="mbar__t">{seriesName}</span>
        <button type="button" className="sd__iconbtn" aria-label={t('episode.share')} onClick={share}>
          <ShareIcon />
        </button>
      </header>

      <div className="sd__page">
        <div className={`sd__hero${previewUrl ? ' is-playing' : ''}`}>
          <Cover movie={{ thumbnail }} className="art" priority />
          {previewUrl ? <video src={previewUrl} playsInline autoPlay controls
            onEnded={() => setPreview(null)}
            onError={() => { setPreview(null); showToast(t('content.loadFailed'), 'error'); }} />
            : canPreview && <button type="button" disabled={preview?.loading} className="series-preview" onClick={previewEpisode}>
              <PlayIcon />{preview?.loading ? t('common.loading') : t('seriesDetail.preview')}
            </button>}
        </div>
        <div className="sd__body">
          <h1 className="sd__tt">{seriesName}</h1>
          <div className="sd__meta">
            {series.categoryName && <span>{series.categoryName}</span>}
            <span>{t('episode.episodesCount', { count: videos.length })}</span>
            {freeCount > 0 && <span className="is-free">{t('seriesDetail.freeCount', { count: freeCount })}</span>}
            {series.vipUnlock && <span className="series-vip-label">{t('home.vipExclusive')}</span>}
          </div>
          {failed && <div className="catalog-alert" role="alert">
            {t('content.loadFailed')}<button onClick={loadSeries}>{t('common.retry')}</button>
          </div>}
          {description ? <p className="sd__desc">{description}</p> : null}
          <button
            type="button"
            className="sd__play"
            disabled={!available}
            onClick={() => {
              if (vipGated) {
                // 线上原版：未登录先弹登录（带 redirect），已登录直接跳 /account/vip
                if (!isAuth) {
                  openLogin(window.location.pathname + window.location.search);
                  return;
                }
                router.push('/account/vip');
                return;
              }
              play(videos[0].episodeNumber);
            }}
          >
            <PlayIcon className="sd__ico sd__ico--lg sd__ico--fill" />
            {!available ? t('seriesDetail.unavailable') : vipGated ? t('episode.vipRequiredCta') : t('home.playNow')}
          </button>
          <div className="sd__acts">
            <button type="button" className={addedToList ? 'is-on' : undefined} aria-pressed={addedToList}
              disabled={collection.loading || collection.busy(seriesId)} onClick={toggleList}>
              {addedToList ? <CheckIcon /> : <PlusIcon />}
              {t('navigation.myList')}
            </button>
            <button type="button" className={liked ? 'is-on' : undefined} aria-pressed={liked} disabled={liking || !heroVideo} onClick={toggleLike}>
              <ThumbIcon />
              {t('seriesDetail.like')}
            </button>
          </div>
          {vipGated && <Link href="/account/vip" className="sd__vip">
            <VipIcon />
            <span>{t('seriesDetail.vipHint')}</span>
            <span className="sd__vip-go">{t('home.viewPlans')}</span>
          </Link>}
          <div className="sd__tabs">
            {TABS.map((item) => (
              <button
                type="button"
                aria-pressed={tab === item.id}
                className={tab === item.id ? 'is-on' : undefined}
                onClick={() => setTab(item.id)}
                key={item.id}
              >
                {t(item.labelKey)}
              </button>
            ))}
          </div>
        </div>

        {tab === 'eps' ? (
          <div className="sd__panel">
            <div className="sd__eps">
              {videos.map((ep, idx) => (
                <button
                  type="button"
                  className="sd__ep"
                  disabled={!available}
                  onClick={() => play(ep.episodeNumber || idx + 1)}
                  key={ep._id || idx}
                >
                  <div className="sd__ep-thumb">
                    <Cover movie={{ thumbnail: ep.videoImage || thumbnail }} />
                    {ep.isLocked ? (
                      <span className="sd__ep-lock" aria-hidden="true">
                        <LockIcon />
                      </span>
                    ) : (
                      <span className="sd__ep-play" aria-hidden="true">
                        <span>
                          <PlayIcon className="sd__ico sd__ico--sm sd__ico--fill" />
                        </span>
                      </span>
                    )}
                  </div>
                  <div className="sd__ep-main">
                    <span className="sd__ep-title">
                      {t('seriesDetail.epN', { n: ep.episodeNumber || idx + 1 })}
                    </span>
                    {ep.duration > 0 && <span className="sd__ep-desc">
                      {Math.floor(ep.duration / 60)}:{String(Math.floor(ep.duration % 60)).padStart(2, '0')}
                    </span>}
                  </div>
                  <span className={`sd__ep-state${ep.isLocked ? ' is-coin' : ' is-free'}`}>
                    {!available ? t('seriesDetail.unavailable') : vipGated ? t('home.vipExclusive')
                      : ep.isLocked ? (Number(ep.coin) > 0 ? t('seriesDetail.price', { count: ep.coin }) : t('episode.locked'))
                      : ep.playbackStatus === 'free_preview' ? t('seriesDetail.free') : t('movieDetails.play')}
                  </span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="sd__panel">
            {similar.length === 0 ? (
              <div className="emptybox">
                <p>{t('home.emptySubtitle')}</p>
              </div>
            ) : (
              <div className="sd__sim">
                {similar.map((item) => (
                  <button
                    type="button"
                    className="sd__sim-card"
                    onClick={() => router.push(`/series/${item._id}`)}
                    key={item._id}
                  >
                    <div className="sd__sim-art">
                      <Cover movie={item} />
                      <span className="sd__sim-name">{item.name}</span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// L40：服务端预取 + 元数据。非法 / 不存在的 id 直接 404，避免 SEO 索引空页。
export async function getServerSideProps(context) {
  const { params, locale, req, query, res: httpResponse } = context;
  const rawId = typeof params?.id === 'string' ? params.id : '';
  const { siteUrl, indexable } = resolvePublishPolicy({ req });
  // L68：地区只取显式市场信号（URL / x-region），不再从界面语言推导。
  const rawRegion = String(query?.region || '').trim().toLowerCase();
  const region = /^[a-z]{2}$/.test(rawRegion) ? rawRegion : null;

  if (!/^[a-f\d]{24}$/i.test(rawId)) {
    return { notFound: true };
  }

  const qs = [`movieSeriesId=${encodeURIComponent(rawId)}`];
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
  const pageIndexable = indexable && publicAccess.listed !== false;
  const availableLanguages = Array.isArray(res.data.languages)
    ? res.data.languages
    : undefined;

  const localized = res.data.localized || {};
  const path = `/series/${rawId}`;
  return {
    props: {
      seriesId: rawId,
      initialSeries: res.data,
      locale,
      siteUrl,
      indexable: pageIndexable,
      seo: {
        indexable: pageIndexable,
        title: localized.name || res.data.movieSeriesName || '',
        description: localized.description || res.data.movieSeriesDescription || '',
        canonical: buildCanonical(siteUrl, locale, path),
        alternates: buildHreflangAlternates(siteUrl, locale, path, availableLanguages),
        image:
          absoluteAssetUrl(localized.thumbnail || res.data.movieSeriesThumbnail, siteUrl) ||
          `${siteUrl}/assets/images/mainLogo.png`,
      },
    },
  };
}

export default function SeriesPage({ seriesId, initialSeries, seo }) {
  const { showToast, user, mounted } = useApp();
  const viewed = useRef(null);
  useEffect(() => {
    if (!mounted || !initialSeries || !seriesId || viewed.current === seriesId) return;
    viewed.current = seriesId;
    void trackAnalytics('detail');
  }, [mounted, seriesId, initialSeries]);
  return (
    <div className="min-h-screen bg-black">
      <SeoHead {...seo} />
      <SeriesDetail key={seriesId + ':' + (user?._id || '')} seriesId={seriesId}
        showToast={showToast} initialSeries={initialSeries} />
    </div>
  );
}
