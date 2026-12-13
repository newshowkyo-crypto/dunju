import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import Link from 'next/link';
import { useApp } from '../../lib/store';
import { DEFAULT_LOCALE } from '../../lib/locale';
import { useUI } from '../../lib/ui';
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
  addToList,
  likeVideo,
} from '../../lib/api';

// 复刻原版模块 201（剧集详情页 /series/[id]）
// 原版路由：/series/[id]，移动端为竖屏详情页，桌面端仅提示「在播放页继续观看」。
// 原版无站头/页脚/底部导航，只有 header.mbar（返回 + 标题 + 分享）。

// ===== 图标（与原版内联 SVG 逐 path 对齐） =====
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

function MuteIcon({ className = 'sd__ico sd__ico--sm', muted }) {
  return muted ? (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
      <path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z" />
      <line x1="22" x2="16" y1="9" y2="15" />
      <line x1="16" x2="22" y1="9" y2="15" />
    </svg>
  ) : (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
      <path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z" />
      <path d="M16 9a5 5 0 0 1 0 6" />
      <path d="M19.364 18.364a9 9 0 0 0 0-12.728" />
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
  const videoRef = useRef(null);

  // L40：服务端预取结果作为首帧数据，避免 SSR HTML 为空、浏览器二次拉取闪烁。
  const [series, setSeries] = useState(initialSeries || null);
  const [loading, setLoading] = useState(!initialSeries);
  const [tab, setTab] = useState('eps');
  const [muted, setMuted] = useState(true);
  const [addedToList, setAddedToList] = useState(false);
  const [liked, setLiked] = useState(false);
  const [similar, setSimilar] = useState([]);

  const videos = series?.videos || [];
  // L40：展示层改用本地化字段（回退到旧标量键），SSR HTML 即包含当前语言内容。
  const seriesName = series?.localized?.name || series?.movieSeriesName || '';
  const thumbnail = series?.localized?.thumbnail || series?.movieSeriesThumbnail || '';
  const description =
    series?.localized?.description || series?.movieSeriesDescription || '';
  // 原版取 category?.name || categoryName 渲染类型行；线上实测两者皆空（接口不回传分类），
  // 故复刻版同样不渲染类型行。

  // 线上原版实测（2026-11-14，模块 201）：ea = series.vipUnlock && !user.isVip。
  // 命中「会员专属」时：头图不自动播放、免费集数记 0、角标追加「会员专属」、
  // 播放按钮变为「开通会员」（未登录先弹登录，已登录直接跳 /account/vip）。
  const vipGated = !!series?.vipUnlock && !user?.isVip;

  // 原版 W：第一个「未锁定且有地址」的剧集，否则回退到第一集（用于头图自动播放）。
  // 会员专属（ea）时不再自动播放，直接取第一集占位。
  const heroVideo = useMemo(
    () => (vipGated ? videos[0] : videos.find((v) => !v.isLocked && v.videoUrl) || videos[0]),
    [videos, vipGated]
  );

  // 原版 $：免费（未锁定且 coin<=0）的集数，用于「第 N 集免费」；会员专属时恒为 0
  const freeCount = useMemo(
    () =>
      vipGated
        ? 0
        : videos.filter((v) => !v.isLocked && !(Number(v.coin) > 0)).length ||
          videos.filter((v) => !v.isLocked).length,
    [videos, vipGated]
  );

  const loadSeries = useCallback(
    async ({ silent = false } = {}) => {
      if (!seriesId) return;
      if (!silent) setLoading(true);
      try {
        const res = await fetchVideosForSeries(seriesId, user?._id);
        if (res?.status && res.data) {
          setSeries(res.data);
          setAddedToList(!!res.data.isAddedToList);
        }
      } catch (err) {
        console.error(err);
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [seriesId, user?._id]
  );

  useEffect(() => {
    // 已有 SSR 数据时静默刷新（补充登录态相关的「已加入片单」等字段）
    loadSeries({ silent: !!initialSeries });
  }, [loadSeries, initialSeries]);

  // 相似推荐：原版取 getTrendingMoviesSeries 第 1 页，剔除本剧后取前 9
  useEffect(() => {
    fetchTrendingPage(1)
      .then(({ rows }) => setSimilar((rows || []).filter((r) => r._id !== seriesId).slice(0, 9)))
      .catch(() => setSimilar([]));
  }, [seriesId]);

  // 头图自动播放：静音状态变化时同步 video.muted 并尝试播放
  useEffect(() => {
    const el = videoRef.current;
    if (el && heroVideo?.videoUrl && !heroVideo.isLocked) {
      el.muted = muted;
      el.play().catch(() => {});
    }
  }, [heroVideo?._id, heroVideo?.videoUrl, heroVideo?.isLocked, muted]);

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
      /* 用户取消分享时原版同样静默 */
    }
  }, [router, seriesId, seriesName, description, t, showToast]);

  const toggleList = useCallback(async () => {
    if (!isAuth || !user?._id) {
      openLogin(window.location.pathname + window.location.search);
      return;
    }
    try {
      await addToList(user._id, seriesId);
      setAddedToList((v) => !v);
      showToast(addedToList ? t('movieDetails.removeFromMyList') : t('movieDetails.addToMyList'));
    } catch (err) {
      showToast(t('share.failed'));
    }
  }, [isAuth, user?._id, openLogin, seriesId, addedToList, t, showToast]);

  const toggleLike = useCallback(async () => {
    if (!isAuth || !user?._id) {
      openLogin(window.location.pathname + window.location.search);
      return;
    }
    const videoId = heroVideo?._id || videos[0]?._id;
    if (!videoId) return;
    try {
      await likeVideo(user._id, videoId);
      setLiked((v) => !v);
    } catch (err) {
      showToast(t('share.failed'));
    }
  }, [isAuth, user?._id, openLogin, heroVideo?._id, videos, t, showToast]);

  if (loading) {
    return (
      <div className="sd lg:hidden">
        <div className="sd__loading">{t('common.loading')}</div>
      </div>
    );
  }

  if (!series) {
    return (
      <div className="sd lg:hidden">
        <header className="mbar">
          <button type="button" className="sd__iconbtn" aria-label={t('common.back')} onClick={() => router.back()}>
            <BackIcon />
          </button>
          <span className="mbar__t">{t('seriesDetail.title')}</span>
        </header>
        <div className="emptybox" style={{ paddingTop: 96 }}>
          <p>{t('seriesDetail.notFound')}</p>
          <Link href="/new" className="newhot__cta">
            {t('nav.newHot')}
          </Link>
        </div>
      </div>
    );
  }

  const heroPlaying = !!heroVideo?.videoUrl && !heroVideo?.isLocked;

  return (
    <div className="sd lg:hidden">
      <header className="mbar">
        <button type="button" className="sd__iconbtn" aria-label={t('common.back')} onClick={() => router.back()}>
          <BackIcon />
        </button>
        <span className="mbar__t">{seriesName}</span>
        <button type="button" className="sd__iconbtn" aria-label={t('episode.share')} onClick={share}>
          <ShareIcon />
        </button>
      </header>

      <div className="sd__page">
        <div className={`sd__hero${heroPlaying ? ' is-playing' : ''}`}>
          {thumbnail ? <img src={assetUrl(thumbnail)} alt="" className="art" /> : null}
          {heroPlaying ? (
            <video
              ref={videoRef}
              src={assetUrl(heroVideo.videoUrl)}
              muted={muted}
              playsInline
              loop
              preload="metadata"
            />
          ) : null}
          {heroPlaying ? (
            <button
              type="button"
              className="sd__mute"
              aria-label={muted ? t('seriesDetail.unmute') : t('seriesDetail.mute')}
              onClick={() => setMuted((v) => !v)}
            >
              <MuteIcon muted={muted} />
            </button>
          ) : null}
        </div>

        <div className="sd__body">
          <h1 className="sd__tt">{seriesName}</h1>
          <div className="sd__meta">
            <span className="sd__age">18+</span>
            <span>{new Date().getFullYear()}</span>
            <span>{t('episode.episodesCount', { count: videos.length })}</span>
            <span className="sd__age">HD</span>
            {freeCount > 0 ? (
              <span className="is-free">{t('seriesDetail.freeEp', { n: Math.min(freeCount, 1) })}</span>
            ) : null}
          </div>
          <div className="sd__badges">
            <span className="newitem__badge">{t('home.updatedBadge')}</span>
            {vipGated ? (
              <span className="newitem__badge">{t('home.vipExclusive')}</span>
            ) : null}
          </div>
          <button
            type="button"
            className="sd__play"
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
              play(1);
            }}
          >
            <PlayIcon className="sd__ico sd__ico--lg sd__ico--fill" />
            {vipGated ? t('episode.vipRequiredCta') : t('movieDetails.play')}
          </button>
          {description ? <p className="sd__desc">{description}</p> : null}
          <div className="sd__acts">
            <button type="button" className={addedToList ? 'is-on' : undefined} onClick={toggleList}>
              {addedToList ? <CheckIcon /> : <PlusIcon />}
              {t('navigation.myList')}
            </button>
            <button type="button" className={liked ? 'is-on' : undefined} onClick={toggleLike}>
              <ThumbIcon />
              {t('seriesDetail.like')}
            </button>
          </div>
          <Link href="/account/vip" className="sd__vip">
            <VipIcon />
            <span>{t('seriesDetail.vipHint')}</span>
            <span className="sd__vip-go">{t('home.viewPlans')}</span>
          </Link>
          <div className="sd__tabs" role="tablist">
            {TABS.map((item) => (
              <button
                type="button"
                role="tab"
                aria-selected={tab === item.id}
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
                  className={`sd__ep${idx === 0 ? ' is-current' : ''}`}
                  onClick={() => play(ep.episodeNumber || idx + 1)}
                  key={ep._id || idx}
                >
                  <div className="sd__ep-thumb">
                    <img src={assetUrl(ep.videoImage || thumbnail)} alt="" loading="lazy" />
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
                    {ep.description || description ? (
                      <p className="sd__ep-desc">{ep.description || description}</p>
                    ) : null}
                  </div>
                  <span className={`sd__ep-state${ep.isLocked ? ' is-coin' : ' is-free'}`}>
                    {ep.isLocked
                      ? Number(ep.coin) > 0
                        ? String(ep.coin)
                        : t('episode.locked')
                      : t('seriesDetail.free')}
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
                      <img src={assetUrl(item.thumbnail)} alt="" loading="lazy" />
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
  const router = useRouter();
  const { t, showToast } = useApp();

  if (!router.isReady) return null;

  return (
    <div className="min-h-screen bg-black">
      <SeoHead {...seo} />
      <SeriesDetail seriesId={seriesId} showToast={showToast} initialSeries={initialSeries} />
      <div className="hidden lg:flex min-h-screen items-center justify-center px-6">
        <div className="text-center max-w-md">
          <p className="text-white/70 mb-6">{t('seriesDetail.openPlayer')}</p>
          <button
            type="button"
            className="px-6 py-3 rounded-xl bg-white text-black font-semibold"
            onClick={() => router.push(episodeHref({ _id: seriesId, name: 'series' }, 1))}
          >
            {t('movieDetails.play')}
          </button>
        </div>
      </div>
    </div>
  );
}
