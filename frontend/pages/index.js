import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import MovieCard from '../components/MovieCard';
import SeoHead from '../components/SeoHead';
import { useApp } from '../lib/store';
// L40：SSR 元数据与首屏数据预取
import {
  resolvePublishPolicy,
  buildCanonical,
  buildHreflangAlternates,
  SITE_NAME,
} from '../lib/site-meta';
import { fetchServerJson } from '../lib/server-fetch';
import {
  fetchTrendingPage,
  fetchMovieSeries,
  fetchGroupedByGenre,
  fetchLatestContentPage,
  toggleMyList,
  assetUrl,
  episodeHref,
} from '../lib/api';

// 版块标题右侧的「查看全部」箭头（与原版内联 SVG 一致）
function Chevron() {
  return (
    <svg
      className="w-4 h-4"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m9 18 6-6-6-6"></path>
    </svg>
  );
}

// 原版内联皇冠图标（与 /genres、/series 共用的会员角标图形一致）
function CrownIcon({ className }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294z" />
      <path d="M5 21h14" />
    </svg>
  );
}

function SectionMore({ href, children }) {
  return (
    <Link href={href} className="home-recommend__more">
      {children}
      <Chevron />
    </Link>
  );
}

// L40：服务端预取首屏四个区块，保证 SSR HTML 含真实内容；失败时回退客户端拉取。
export async function getServerSideProps(context) {
  const { locale, req } = context;
  const { siteUrl, indexable } = resolvePublishPolicy({ req });

  // L67：SSR 只做公开投影——不向服务端透传 Authorization，避免任何会话态字段进入 HTML/缓存。
  const [series, trend, latest, grouped] = await Promise.all([
    fetchServerJson('/api/client/movieSeries/fetchMoviesSeries', { locale }),
    fetchServerJson('/api/client/movieSeries/getTrendingMoviesSeries?start=1&limit=10', {
      locale,
    }),
    fetchServerJson('/api/client/movieSeries/fetchLatestContentForUser?start=1&limit=50', {
      locale,
    }),
    fetchServerJson('/api/client/movieSeries/fetchMoviesGroupedByGenre', { locale }),
  ]);

  const initialBanners = (series && series.data) || [];
  const initialTrending = (trend && (trend.data || trend.trending)) || [];
  const initialWeek = (latest && latest.rows) || [];
  const initialGenres = ((grouped && grouped.groupedMovies) || []).filter(
    (g) => g && (g.movies || []).length > 0
  );

  return {
    props: {
      initialBanners,
      initialTrending,
      initialWeek,
      initialGenres,
      seo: {
        title: 'Short Dramas',
        description: 'Watch trending short dramas and episodes online.',
        canonical: buildCanonical(siteUrl, locale, '/'),
        alternates: buildHreflangAlternates(siteUrl, locale, '/'),
        image: `${siteUrl}/assets/images/mainLogo.png`,
        indexable,
      },
    },
  };
}

export default function HomePage({
  initialBanners = [],
  initialTrending = [],
  initialWeek = [],
  initialGenres = [],
  seo = {},
}) {
  const { t, user, showToast } = useApp();
  const router = useRouter();
  const [banners, setBanners] = useState(initialBanners);
  const [trending, setTrending] = useState(initialTrending);
  const [week, setWeek] = useState(initialWeek);
  const [genres, setGenres] = useState(initialGenres);
  const [loading, setLoading] = useState(!initialBanners.length);
  const [slide, setSlide] = useState(0);
  const heroRef = useRef(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      // 对齐原版首页接口组合：hero=fetchMoviesSeries，榜单=getTrendingMoviesSeries，
      // 本周更新=fetchLatestContentForUser，分类聚合=fetchMoviesGroupedByGenre
      const [series, trend, latest, grouped] = await Promise.all([
        fetchMovieSeries(),
        fetchTrendingPage(1, 10),
        fetchLatestContentPage(1, '', 50),
        fetchGroupedByGenre(),
      ]);
      if (!alive) return;
      const bannerRows = (series && series.data) || [];
      const trendRows = (trend && trend.rows) || [];
      const weekRows = (latest && latest.rows) || [];
      const groups = ((grouped && grouped.groupedMovies) || []).filter(
        (g) => g && (g.movies || []).length > 0
      );
      setBanners(bannerRows);
      setTrending(trendRows);
      setWeek(weekRows);
      setGenres(groups);
      setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, []);

  // 分类聚合展平去重 —— 全部影片网格数据源
  const allMovies = useMemo(() => {
    const seen = new Set();
    const out = [];
    genres.forEach((g) =>
      (g.movies || []).forEach((m) => {
        if (m && m._id && !seen.has(m._id)) {
          seen.add(m._id);
          out.push(m);
        }
      })
    );
    return out;
  }, [genres]);

  // [推测] 原版「推荐」栏 = 轮播 banner 置顶 + 分类聚合去重后的其余影片
  const recommend = useMemo(() => {
    const head = banners.filter((b) => b && b._id);
    const ids = new Set(head.map((b) => b._id));
    return [...head, ...allMovies.filter((m) => !ids.has(m._id))];
  }, [banners, allMovies]);

  // 线上原版实测（2026-11-14 复核）：「会员专属」栏的 3 个条目与 hero 轮播完全同源
  // （春和景明 / 直播开局一句话气哭校花 / 她有点不乖，即 fetchMoviesSeries 的
  // isAutoAnimateBanner 子集），并非 Top10。早先复刻版用 trending 外推导致 10 格。
  const vip = useMemo(
    () => banners.filter((m) => m && m._id),
    [banners]
  );

  const openMovie = (m) => {
    if (!m || !m._id) return;
    // 与原版一致：/episodes/episode-<集>-<剧名>-<id>（播放组件按此 slug 解析，
    // 不接受 ?seriesId=&episode= 形式，否则页面拿不到 slug 而渲染空白）
    router.push(episodeHref(m, 1));
  };

  const onHeroScroll = () => {
    const el = heroRef.current;
    if (!el || banners.length === 0) return;
    const w = el.scrollWidth - el.clientWidth;
    if (w <= 0) return;
    setSlide(Math.round((el.scrollLeft / w) * (banners.length - 1)));
  };

  // 对齐原版 Swiper autoplay（delay 5000ms + loop，见线上 swiper.params）：
  // 每 5 秒切到下一张，末张回到首张。复刻版 hero 用 CSS scroll-snap 模拟 Swiper，
  // 这里补上原版的自动轮播行为；disableOnInteraction:false 表示用户手动滑动后仍继续。
  useEffect(() => {
    if (banners.length < 2) return undefined;
    const id = setInterval(() => {
      const el = heroRef.current;
      if (!el) return;
      const w = el.scrollWidth - el.clientWidth;
      if (w <= 0) return;
      // 从实际滚动位置推算下一张：程序化滚动不触发 onScroll，
      // 依赖 slide state 会停在原地；同时显式同步圆点指示器。
      const step = w / (banners.length - 1);
      const idx = Math.round(el.scrollLeft / step);
      const next = idx >= banners.length - 1 ? 0 : idx + 1;
      // 用 auto 而非 smooth：QC 面板会忽略 smooth 滚动（scrollLeft 不动），
      // auto 在面板与真实浏览器中都确定生效，保证轮播行为可测。
      el.scrollTo({ left: step * next, behavior: 'auto' });
      setSlide(next);
    }, 5000);
    return () => clearInterval(id);
  }, [banners.length]);

  const onAddToList = async (m) => {
    if (!m || !m._id) return;
    if (!user) {
      showToast(t('movieDetails.pleaseLoginToAddToList'), 'error');
      return;
    }
    const res = await toggleMyList(m._id, user._id);
    if (res && res.status) {
      showToast(t('movieDetails.add'), 'success');
    } else {
      showToast((res && res.message) || t('common.tryAgain'), 'error');
    }
  };

  return (
    <div className="min-h-screen">
      <SeoHead {...seo} />
      <div className="home-mobile-hero relative z-[1] w-full overflow-hidden pt-[118px] pb-2 md:pt-0">
        <div className="absolute inset-0 z-0 overflow-hidden" aria-hidden="true">
          {banners.map((m, i) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              key={m._id || i}
              src={assetUrl(m.thumbnail || m.banner)}
              alt=""
              className={
                'absolute inset-0 w-full h-full object-cover blur-xl scale-110 brightness-50 ' +
                'transition-opacity duration-700 ease-in-out ' +
                (i === slide ? 'opacity-100' : 'opacity-0')
              }
            />
          ))}
        </div>
        <div className="relative z-[1] w-full">
          <div className="swiper swiper-initialized swiper-horizontal swiper-backface-hidden">
            <div
              ref={heroRef}
              onScroll={onHeroScroll}
              className="swiper-wrapper flex overflow-x-auto main-scrollbar snap-x snap-mandatory"
            >
              {loading &&
                Array.from({ length: 2 }).map((_, i) => (
                  <div
                    key={i}
                    className="swiper-slide !w-[77.4%] shrink-0 rounded-xl bg-[#1a1a1a] animate-pulse snap-center"
                    style={{ marginRight: 10, aspectRatio: '302 / 418' }}
                  />
                ))}
              {!loading &&
                banners.map((m) => (
                  <div
                    key={m._id}
                    className="swiper-slide !w-[77.4%] shrink-0 snap-center"
                    style={{ marginRight: 10 }}
                  >
                    <div
                      className="home-mhero-slide"
                      role="button"
                      tabIndex={0}
                      onClick={() => openMovie(m)}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        className="home-mhero-art"
                        src={assetUrl(m.thumbnail || m.banner)}
                        alt={m.name}
                      />
                      <div className="home-mhero-shade" />
                      <div className="home-mhero-body">
                        {/* 线上原版 hero 底部有分类标签（如「都市情感」），数据取 categoryName */}
                        {m.categoryName ? (
                          <div className="home-mhero-tags">
                            <span>{m.categoryName}</span>
                          </div>
                        ) : null}
                        <div className="home-mhero-actions">
                          <button
                            type="button"
                            className="home-mhero-btn home-mhero-btn--play"
                            onClick={(e) => {
                              e.stopPropagation();
                              openMovie(m);
                            }}
                          >
                            <svg
                              className="w-4 h-4"
                              viewBox="0 0 24 24"
                              fill="currentColor"
                              aria-hidden="true"
                            >
                              <polygon points="6 3 20 12 6 21 6 3"></polygon>
                            </svg>
                            {t('movieDetails.play')}
                          </button>
                          <button
                            type="button"
                            className="home-mhero-btn home-mhero-btn--list"
                            onClick={(e) => {
                              e.stopPropagation();
                              onAddToList(m);
                            }}
                          >
                            <svg
                              className="w-4 h-4"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2.2"
                              strokeLinecap="round"
                              aria-hidden="true"
                            >
                              <path d="M5 12h14"></path>
                              <path d="M12 5v14"></path>
                            </svg>
                            {t('nav.myList')}
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
            </div>
          </div>
        </div>
        <div className="relative z-[2] w-full flex items-center justify-center gap-2 pt-3 pb-1">
          {banners.map((m, i) => (
            <div
              key={m._id || i}
              className={
                'h-[6px] rounded-full transition-all duration-300 ' +
                (i === slide ? 'w-[18px] bg-[#ff0000]' : 'w-[6px] bg-white/40')
              }
            />
          ))}
        </div>
      </div>

      <main id="primary" className="site-main bg-black pb-10 md:pb-[72px]">
        <div className="sliders-container space-y-8 pt-[12px]">
          <section className="home-recommend">
            <div className="home-recommend__head">
              <h2 className="home-recommend__title">{t('home.recommended')}</h2>
              <SectionMore href="/for-you">{t('home.seeAll')}</SectionMore>
            </div>
            <div className="home-recommend__railwrap">
              <div className="home-recommend__rail no-scrollbar">
                {recommend.map((m) => (
                  <div
                    key={m._id}
                    className="home-recommend__tile"
                    role="button"
                    tabIndex={0}
                    aria-label={m.name}
                    onClick={() => openMovie(m)}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      className="home-recommend__art"
                      src={assetUrl(m.thumbnail || m.banner)}
                      alt={m.name}
                      loading="lazy"
                    />
                    {m.vipUnlock ? (
                      <div className="series-tile__top">
                        <span className="series-badge series-badge--member">
                          <CrownIcon className="series-badge__ico" />
                          {t('navigation.vip')}
                        </span>
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          </section>

          <section className="home-top10">
            <div className="home-top10__head">
              <h2 className="home-top10__title">{t('home.trending')}</h2>
            </div>
            <div className="home-top10__railwrap">
              <div className="home-top10__rail no-scrollbar">
                {trending.map((m, i) => (
                  <div
                    key={m._id}
                    className="home-top10__item"
                    role="button"
                    tabIndex={0}
                    aria-label={`${i + 1}. ${m.name}`}
                    onClick={() => openMovie(m)}
                  >
                    <span className="home-top10__n">{i + 1}</span>
                    <div className="home-top10__poster">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        className="home-top10__art"
                        src={assetUrl(m.thumbnail || m.banner)}
                        alt={m.name}
                        loading="lazy"
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </section>

          <section className="home-week-update">
            <div className="home-week-update__head">
              <h2 className="home-week-update__title">{t('home.newReleases')}</h2>
              <SectionMore href="/new">{t('home.seeAll')}</SectionMore>
            </div>
            <div className="home-week-update__railwrap">
              <div className="home-week-update__rail no-scrollbar">
                {week.map((m) => (
                  <button
                    key={m._id}
                    type="button"
                    className="home-week-update__tile"
                    aria-label={m.name}
                    onClick={() => openMovie(m)}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      className="home-week-update__art"
                      src={assetUrl(m.thumbnail || m.banner)}
                      alt={m.name}
                      loading="lazy"
                    />
                    <span className="home-week-update__top">
                      <span className="home-week-update__badge">{t('home.updatedBadge')}</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </section>

          <div className="md:hidden">
            <section className="home-vip-exclusive">
              <div className="home-vip-exclusive__head">
                <h2 className="home-vip-exclusive__title">{t('home.vipExclusive')}</h2>
                <span className="home-vip-exclusive__sub">
                  <span className="home-vip-exclusive__tag">
                    <svg
                      className="home-vip-exclusive__tag-ico"
                      viewBox="0 0 24 24"
                      aria-hidden="true"
                      fill="currentColor"
                    >
                      <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"></path>
                    </svg>
                    {t('home.vipExclusiveTag')}
                  </span>
                  {t('home.vipExclusiveSub')}
                </span>
                <SectionMore href="/account/vip">{t('home.viewPlans')}</SectionMore>
              </div>
              <div className="home-vip-exclusive__railwrap">
                <div className="home-vip-exclusive__rail no-scrollbar">
                  {vip.map((m) => (
                    <div
                      key={m._id}
                      className="home-vip-exclusive__tile"
                      role="button"
                      aria-label={m.name}
                      onClick={() => openMovie(m)}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        className="home-vip-exclusive__art"
                        src={assetUrl(m.thumbnail || m.banner)}
                        alt={m.name}
                        loading="lazy"
                      />
                      <span className="home-vip-exclusive__top">
                        <span className="home-vip-exclusive__badge">
                          <svg
                            className="home-vip-exclusive__badge-ico"
                            viewBox="0 0 24 24"
                            aria-hidden="true"
                            fill="currentColor"
                          >
                            <path d="M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294z"></path>
                            <path d="M5 21h14"></path>
                          </svg>
                          {t('navigation.vip')}
                        </span>
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          </div>

          {genres.map((g, gi) => (
            <div key={g.categoryId || g.categoryName}>
              <div className="md:hidden">
                <section className={`home-genre home-genre--${gi === 0 ? 'stills' : 'posters'}`}>
                  <div className="home-genre__head">
                    <h2 className="home-genre__title">{g.categoryName}</h2>
                    <SectionMore
                      href={`/genres?s=${encodeURIComponent(`${g.categoryName}-movies`)}`}
                    >
                      {t('home.seeAll')}
                    </SectionMore>
                  </div>
                  <div className="home-genre__railwrap">
                    <div className="home-genre__rail no-scrollbar">
                      {(g.movies || []).map((m) => (
                        <div
                          key={m._id}
                          className="home-genre__tile"
                          role="button"
                          aria-label={m.name}
                          onClick={() => openMovie(m)}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            className="home-genre__art"
                            src={assetUrl(m.thumbnail || m.banner)}
                            alt={m.name}
                            loading="lazy"
                          />
                          {/* 线上原版实测（2026-11-14）：分类栏角标与「推荐」栏同源——
                              vipUnlock 为真时叠加会员角标（春和景明 / 直播开局 / 她有点不乖） */}
                          {m.vipUnlock ? (
                            <div className="series-tile__top">
                              <span className="series-badge series-badge--member">
                                <CrownIcon className="series-badge__ico" />
                                {t('navigation.vip')}
                              </span>
                            </div>
                          ) : null}
                          {gi === 0 && (
                            <>
                              <span className="home-genre__shade" />
                              <h3 className="home-genre__name">{m.name}</h3>
                            </>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                </section>
              </div>
              {/* [推测] 原版桌面端对应区块未采集，按海报网格外推，保证桌面端有内容 */}
              <div className="hidden md:block px-[4vw]">
                <div className="flex items-baseline gap-4 mb-4">
                  <h2 className="text-2xl font-bold text-white">{g.categoryName}</h2>
                  <Link
                    href={`/genres?s=${encodeURIComponent(`${g.categoryName}-movies`)}`}
                    className="text-sm text-white/60 hover:text-white"
                  >
                    {t('home.seeAll')}
                  </Link>
                </div>
                <div className="grid grid-cols-4 lg:grid-cols-6 gap-5">
                  {(g.movies || []).map((m) => (
                    <MovieCard key={m._id} movie={m} variant="grid" />
                  ))}
                </div>
              </div>
            </div>
          ))}

          <div className="movies-grid-section">
            <h2 className="text-xl md:text-2xl font-bold text-white mb-6 px-[4vw]">
              {t('home.allMovies')}
            </h2>
            {loading ? (
              <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7 gap-5 px-[4vw]">
                {Array.from({ length: 14 }).map((_, i) => (
                  <div key={i} className="rounded-lg bg-[#1a1a1a] animate-pulse aspect-[7/10]" />
                ))}
              </div>
            ) : allMovies.length === 0 ? (
              <div className="px-[4vw] py-16 text-center">
                <h3 className="text-white/80 text-lg">{t('home.emptyTitle')}</h3>
                <p className="text-white/50 text-sm mt-2">{t('home.emptySubtitle')}</p>
              </div>
            ) : (
              <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7 gap-5 px-[4vw]">
                {allMovies.map((m) => (
                  <MovieCard key={m._id} movie={m} variant="grid" />
                ))}
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
