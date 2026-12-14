import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { PlayIcon } from '../components/Icons';
import MemberBadge from '../components/MemberBadge';
import MovieSlider, { Arrow } from '../components/MovieSlider';
import MovieCard, { Cover, displayMovie, SaveMovie } from '../components/MovieCard';
import SeoHead from '../components/SeoHead';
import { useApp } from '../lib/store';
// L40：SSR 元数据与首屏数据预取
import {
  resolvePublishPolicy,
  buildCanonical,
  buildHreflangAlternates,
} from '../lib/site-meta';
import { fetchServerJson } from '../lib/server-fetch';
import {
  fetchTrendingPage,
  fetchMovieSeries,
  fetchGroupedByGenre,
  fetchLatestContentPage,
  resolveRegionFromWindow,
  episodeHref,
} from '../lib/api';

const homeDescriptions = {
  'zh-CN': '在线观看热门短剧，浏览最新剧集、排行榜和分类片单。',
  'en-US': 'Watch trending short dramas and episodes online.',
  'ja-JP': '人気のショートドラマをオンラインで視聴。新着エピソードやランキングから作品を探せます。',
  'ko-KR': '인기 숏드라마를 감상하고 최신 에피소드와 장르별 순위를 둘러보세요.',
  'id-ID': 'Tonton drama pendek populer dan temukan episode terbaru, peringkat, serta pilihan genre.',
  'vi-VN': 'Xem phim ngắn thịnh hành, khám phá tập mới, bảng xếp hạng và các thể loại.',
  'pt-BR': 'Assista a minidramas em alta e explore episódios novos, rankings e gêneros.',
  'es-MX': 'Mira dramas cortos en tendencia y descubre nuevos episodios, rankings y géneros.',
};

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
  const initialWeek = (latest && latest.videos) || [];
  const initialGenres = ((grouped && grouped.groupedMovies) || []).filter(
    (g) => g && (g.movies || []).length > 0
  );

  return {
    props: {
      initialOK: [series, trend, latest, grouped].every((r) => !!r?.status),
      initialLocale: locale || '',
      initialBanners,
      initialTrending,
      initialWeek,
      initialGenres,
      seo: {
        title: '',
        description: homeDescriptions[locale] || homeDescriptions['en-US'],
        canonical: buildCanonical(siteUrl, locale, '/'),
        alternates: buildHreflangAlternates(siteUrl, locale, '/'),
        image: `${siteUrl}/assets/brand/lume.svg`,
        indexable,
      },
    },
  };
}

function Spotlight({ movies }) {
  const { t } = useApp();
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [hover, setHover] = useState(false);
  const touch = useRef(null);
  const count = movies.length;
  const active = index % count;
  const film = displayMovie(movies[active]);
  const change = (step) => {
    setPaused(true);
    setIndex((prev) => (prev + step + count) % count);
  };

  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const stop = () => { if (media.matches) setPaused(true); };
    stop();
    media.addEventListener('change', stop);
    return () => media.removeEventListener('change', stop);
  }, []);

  useEffect(() => {
    if (count < 2 || paused || hover) return;
    const timer = setInterval(() => {
      if (!document.hidden) setIndex((prev) => (prev + 1) % count);
    }, 6500);
    return () => clearInterval(timer);
  }, [paused, hover, count]);

  return (
    <section className="spotlight" aria-label={t('home.featured')}
      onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
      onFocus={(e) => { if (e.target.matches(':focus-visible')) setPaused(true); }}
      onTouchStart={(e) => { touch.current = e.touches[0]; }}
      onTouchEnd={(e) => {
        if (!touch.current || count < 2) return;
        const dx = e.changedTouches[0].clientX - touch.current.clientX;
        const dy = e.changedTouches[0].clientY - touch.current.clientY;
        if (Math.abs(dx) > Math.max(45, Math.abs(dy))) change(dx < 0 ? 1 : -1);
      }}>
      <Link className="spotlight-art" href={episodeHref(film, 1)} tabIndex={-1} aria-label={film.name} prefetch={false}>
        <Cover movie={film} priority key={film._id} />
      </Link>
      <div className="spotlight-body">
        <div className="spotlight-caption" aria-live={paused ? 'polite' : 'off'}>
          <div className="spotlight-meta">
            <strong>{film.categoryName || t('home.featured')}</strong>
            {film.episodeCount > 0 && <span>{t('episode.episodesCount', { count: film.episodeCount })}</span>}
            <MemberBadge show={film.vipUnlock} wrap={false} />
          </div>
          <h1>{film.name}</h1>
          {film.description && <p>{film.description}</p>}
        </div>
        <div className="spotlight-actions">
          <Link href={episodeHref(film, 1)} prefetch={false}><PlayIcon />{t('home.playNow')}</Link>
          <SaveMovie movie={film} label />
        </div>
      </div>
      {count > 1 && (
        <div className="spotlight-nav" dir="ltr">
          <button type="button" aria-label={t('home.previous')} onClick={() => change(-1)}><Arrow back /></button>
          <span>{String(active + 1).padStart(2, '0')}</span>
          <i><b style={{ width: ((active + 1) * 100 / count) + '%' }} /></i>
          <span>{String(count).padStart(2, '0')}</span>
          <button type="button" aria-label={t('home.next')} onClick={() => change(1)}><Arrow /></button>
          <button type="button" aria-label={t(paused ? 'home.resume' : 'home.pause')} onClick={() => setPaused(!paused)}>
            {paused ? <PlayIcon /> : <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="currentColor"><path d="M3 2h3v12H3zM10 2h3v12h-3z" /></svg>}
          </button>
        </div>
      )}
    </section>
  );
}

export default function HomePage({ initialBanners, initialTrending, initialWeek, initialGenres, initialOK, initialLocale, seo }) {
  const { t, locale } = useApp();
  const router = useRouter();
  // Keep invitations already sent with the former /?ref= route usable.
  useEffect(() => {
    if (router.isReady && typeof router.query.ref === 'string' && router.query.ref.trim()) {
      router.replace({ pathname: '/share', query: { ref: router.query.ref.slice(0, 64) } });
    }
  }, [router.isReady, router.query.ref]);

  const [banners, setBanners] = useState(initialBanners);
  const [trending, setTrending] = useState(initialTrending);
  const [week, setWeek] = useState(initialWeek);
  const [genres, setGenres] = useState(initialGenres);
  const [loading, setLoading] = useState(!initialOK);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!router.isReady) return;
    if (!retry && initialOK && initialLocale === locale && !resolveRegionFromWindow()) {
      setBanners(initialBanners);
      setTrending(initialTrending);
      setWeek(initialWeek);
      setGenres(initialGenres);
      setFailed(false);
      setLoading(false);
      return;
    }
    let alive = true;
    setLoading(true);
    setFailed(false);
    Promise.allSettled([
      fetchMovieSeries(), fetchTrendingPage(1, 10), fetchLatestContentPage(1, '', 50), fetchGroupedByGenre(),
    ]).then(([a, b, c, d]) => {
      if (!alive) return;
      setBanners(a.value?.data || []);
      setTrending(b.value?.rows || []);
      setWeek(c.value?.rows || []);
      setGenres((d.value?.groupedMovies || []).filter((g) => g?.movies?.length));
      setFailed(!(a.value?.status && b.value?.ok && c.value?.ok && d.value?.status));
      setLoading(false);
    });
    return () => { alive = false; };
  }, [retry, locale, router.isReady, router.query.region, router.query.market, initialOK, initialLocale,
    initialBanners, initialTrending, initialWeek, initialGenres]);

  const catalog = useMemo(() => {
    const ids = new Set();
    return [...genres.flatMap((g) => g.movies), ...week, ...trending, ...banners]
      .filter((m) => m?._id && !ids.has(m._id) && ids.add(m._id));
  }, [genres, week, trending, banners]);
  const features = banners.filter((m) => m.episodeCount !== 0);
  const highlights = new Set(features.map((m) => m._id));
  const other = catalog.filter((m) => !highlights.has(m._id));
  const vip = catalog.filter((m) => m.vipUnlock);

  return (
    <div id="primary" className={`discovery ${!features.length ? 'discovery--plain' : ''}`}>
      <SeoHead {...seo} />
      {features.length > 0 && <Spotlight movies={features} />}
      {failed && !!catalog.length && <div className="catalog-alert" role="alert">
        {t('content.loadFailed')}<button onClick={() => setRetry((n) => n + 1)}>{t('common.retry')}</button>
      </div>}
      {!catalog.length && <section className="catalog-empty premiere" aria-busy={loading}>
        <div role={failed ? 'alert' : 'status'}>
          <h1>{t(loading ? 'home.loading' : failed ? 'content.loadFailed' : 'home.emptyTitle')}</h1>
          {!loading && !failed && <p>{t('home.emptySubtitle')}</p>}
        </div>
        <button type="button" disabled={loading} onClick={() => setRetry((n) => n + 1)}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M20 5v6h-6M20 11a8 8 0 1 0-1.6 6" />
          </svg>
          {t('common.retry')}
        </button>
      </section>}
      <MovieSlider title={t('home.recommended')} movies={other.slice(0, 12)} moreHref="/for-you" />
      <MovieSlider title={t('home.popular')} movies={trending} moreHref="/ranking" rank />
      <MovieSlider title={t('home.recent')} movies={week.slice(0, 12)} moreHref="/new" />
      <MovieSlider title={t('home.vipExclusive')} movies={vip.slice(0, 12)} moreHref="/account/vip" moreText={t('home.viewPlans')} />
      {genres.map((g) => (
        <MovieSlider key={g.categoryId || g.categoryName} title={g.localized?.categoryName || g.categoryName} movies={g.movies.slice(0, 12)}
          moreHref={`/genres?s=${encodeURIComponent(g.categoryName + '-movies')}`} />
      ))}
      {!!catalog.length && <section className="catalog-all">
        <h2>{t('home.allMovies')}</h2>
        <div>{catalog.map((m) => <MovieCard key={m._id} movie={m} />)}</div>
      </section>}
    </div>
  );
}
