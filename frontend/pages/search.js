import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import MovieCard from '../components/MovieCard';
import Pagination from '../components/Pagination';
import { useApp } from '../lib/store';
import { searchContentPage, fetchMostSearchedPage, fetchTrendingPage } from '../lib/api';

const VP = 10;

// 复刻原版模块 7073 的加载骨架
function SearchSkeleton() {
  return (
    <div className="space-y-5">
      {[...Array(6)].map((_, i) => (
        <div
          key={i}
          className="flex flex-col sm:flex-row items-start gap-5 w-full rounded-lg bg-[#1f1f1f] md:bg-transparent"
        >
          <div className="w-full sm:w-48 md:w-44 aspect-video sm:aspect-[2/3] flex-shrink-0">
            <div className="w-full h-full bg-[#0f0f0f] rounded-t-lg animate-pulse" />
          </div>
          <div className="flex flex-col w-full gap-4 p-2 md:p-0">
            <div className="h-6 bg-[#0f0f0f] rounded w-3/4 animate-pulse" />
            <div className="hidden md:block space-y-2">
              <div className="h-4 bg-[#0f0f0f] rounded w-full animate-pulse" />
              <div className="h-4 bg-[#0f0f0f] rounded w-5/6 animate-pulse" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

export default function SearchPage() {
  const { t, locale } = useApp();
  const router = useRouter();

  const keyword = typeof router.query.keyword === 'string' ? router.query.keyword : '';

  const [results, setResults] = useState([]);
  const [mostSearched, setMostSearched] = useState([]);
  const [mostTotal, setMostTotal] = useState(0);
  const [mostPage, setMostPage] = useState(1);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState(keyword);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const composing = useRef(false);
  const timer = useRef();
  const lastQuery = useRef('');
  const page = Math.max(1, Math.min(Math.ceil(results.length / VP), parseInt(router.query.page, 10) || 1));

  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!router.isReady) return;
    if (lastQuery.current !== keyword) {
      clearTimeout(timer.current);
      setDraft(keyword);
      lastQuery.current = keyword;
    }
    let alive = true;
    setLoading(true);
    setFailed(false);
    setResults([]);
    searchContentPage({ query: keyword.trim() || 'All' })
      .then((rows) => { if (alive) setResults(rows); })
      .catch(() => { if (alive) setFailed(true); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [router.isReady, keyword, retry, locale]);

  useEffect(() => {
    if (keyword || !router.isReady) return;
    let alive = true;
    setLoadingMore(true);
    (async () => {
      const { items, total } = await fetchMostSearchedPage(1, 10);
      const rows = items.length ? items : (await fetchTrendingPage(1, 10)).rows;
      if (!alive) return;
      setMostSearched(rows);
      setMostTotal(items.length ? total : rows.length);
      setMostPage(1);
    })().catch(() => { if (alive) setMostSearched([]); })
      .finally(() => { if (alive) setLoadingMore(false); });
    return () => { alive = false; };
  }, [keyword, locale, router.isReady]);

  const visible = useMemo(() => {
    const start = (page - 1) * VP;
    return results.slice(start, start + VP);
  }, [results, page]);

  const goSearch = (value, now = false) => {
    setDraft(value);
    clearTimeout(timer.current);
    if (composing.current) return;
    const q = value.trim();
    const submit = () => {
      lastQuery.current = q;
      const query = { ...router.query };
      delete query.page;
      if (q) query.keyword = q;
      else delete query.keyword;
      router.replace({ pathname: '/search', query }, undefined, { shallow: true, scroll: false });
      window.scrollTo(0, 0);
    };
    if (now) submit();
    else timer.current = setTimeout(submit, 300);
  };

  const loadMoreSearched = async () => {
    const next = mostPage + 1;
    setLoadingMore(true);
    try {
      const { items, total } = await fetchMostSearchedPage(next, 10);
      setMostSearched((prev) => [...prev, ...items]);
      setMostTotal(total);
      setMostPage(next);
    } catch {
      setMostTotal(mostSearched.length);
    } finally {
      setLoadingMore(false);
    }
  };

  const showRecommended = !keyword;

  return (
    <div className="catalog-search px-[4vw]">
          <p className="homeClass hidden md:block text-[#878787] pb-5">
            <Link href="/">{t('navigation.home')}</Link> /{' '}
            <span className="text-white capitalize">{t('navigation.search')}</span>
          </p>

          <div className="catalog-search-box">
            <div className="relative">
              <span className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/assets/images/search.svg" alt="" className="w-5 h-5" />
              </span>
              <input
                type="text"
                placeholder={t('search.placeholder')}
                aria-label={t('navigation.search')}
                maxLength={160}
                value={draft}
                onCompositionStart={() => { composing.current = true; clearTimeout(timer.current); }}
                onCompositionEnd={(e) => { composing.current = false; goSearch(e.currentTarget.value); }}
                onChange={(e) => goSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || composing.current || e.keyCode === 229) return;
                  if (e.key === 'Enter') goSearch(draft, true);
                  if (e.key === 'Escape') goSearch('', true);
                }}
                className="w-full bg-[#1a1a1a] border border-[#2a2a2a] rounded-[8px] text-white pl-12 pr-12 py-3 focus:outline-none focus:border-demo-pink/40"
              />
              {draft.length > 0 && (
                <button
                  type="button"
                  onClick={() => goSearch('', true)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-white transition"
                  aria-label={t('search.clear')}
                >
                  ✖
                </button>
              )}
            </div>
          </div>

          {!keyword && mostSearched.length > 0 && (
            <div className="pt-6">
              <h4 className="text-white text-base font-semibold mb-3">{t('search.mostSearched')}</h4>
              <div className="flex flex-wrap items-center gap-2">
                {mostSearched.map((item) => {
                  const label =
                    item?.keyword || item?.localized?.name || item?.name || item?.title;
                  if (!label) return null;
                  return (
                    <button
                      key={item._id || label}
                      type="button"
                      className="text-white bg-[#1a1a1a] rounded-lg px-3 py-2 cursor-pointer hover:bg-[#2a2a2a] text-sm transition-colors capitalize"
                      onClick={() => goSearch(label, true)}
                    >
                      {label}
                    </button>
                  );
                })}
                {mostSearched.length < mostTotal && (
                  <button
                    type="button"
                    onClick={loadMoreSearched}
                    disabled={loadingMore}
                    className="text-red-500 hover:text-red-400 text-sm underline mx-3 disabled:opacity-50"
                  >
                    {t(loadingMore ? 'common.loading' : 'home.moreMovies')}
                  </button>
                )}
              </div>
            </div>
          )}

          {showRecommended && (
            <div className="flex items-center pt-6">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {/* 原版该图标无 className，按 natural 18×18 渲染 */}
              <img src="/assets/images/saveMovie.png" alt="" />
              <h1 className="text-xl text-white font-bold ml-3">{t('search.recommendedForYou')}</h1>
            </div>
          )}

          <div className="grid grid-cols-1 gap-5 my-6">
            {loading ? (
              <SearchSkeleton />
            ) : failed ? (
              <div role="alert" className="catalog-alert">
                {t('content.loadFailed')}<button onClick={() => setRetry((n) => n + 1)}>{t('common.retry')}</button>
              </div>
            ) : visible.length > 0 ? (
              visible.map((movie) => <MovieCard key={movie._id} movie={movie} variant="row" />)
            ) : (
              <p className="text-white text-center col-span-full py-12">{t('search.noMoviesFound')}</p>
            )}
          </div>

          <div className="pb-10 md:pb-[72px] pt-[30px]">
            {results.length > VP && (
              <Pagination
                totalItems={results.length}
                itemsPerPage={VP}
                currentPage={page}
                onPageChange={(page) => {
                  router.push({ pathname: '/search', query: { ...router.query, page } }, undefined, { shallow: true });
                  window.scrollTo(0, 0);
                }}
              />
            )}
          </div>
    </div>
  );
}
