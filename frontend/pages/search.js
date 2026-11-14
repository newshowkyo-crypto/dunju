import React, { useEffect, useMemo, useState } from 'react';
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
  const { t, user } = useApp();
  const router = useRouter();

  const keyword = typeof router.query.keyword === 'string' ? router.query.keyword : '';

  const [results, setResults] = useState([]);
  const [mostSearched, setMostSearched] = useState([]);
  const [mostTotal, setMostTotal] = useState(0);
  const [mostPage, setMostPage] = useState(1);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);

  useEffect(() => {
    if (!router.isReady) return;
    setPage(1);
    setLoading(true);
    // 原版无关键字时传字面量 'All'（区分大小写，后端据此返回全部影片）
    const q = keyword.trim() || 'All';
    searchContentPage({ query: q, userId: user?._id })
      .then(setResults)
      .catch(() => setResults([]))
      .finally(() => setLoading(false));
  }, [router.isReady, keyword, user?._id]);

  useEffect(() => {
    if (keyword) return;
    setLoadingMore(true);
    // 线上实测（2026-11-13）：原版 /search 会调用 getMostSearched，但该接口在原版
    // 服务端并不存在（返回 404），页面实际回退到 getTrendingMoviesSeries ——
    // 「热门搜索」的 10 个词条就是 trending 榜单的剧名。复刻版同样兜底到 trending。
    fetchMostSearchedPage(1, 10)
      .then(({ items, total }) => {
        if (items.length) {
          setMostSearched(items);
          setMostTotal(total);
          setMostPage(1);
          return null;
        }
        return fetchTrendingPage(1, 10).then(({ rows }) => {
          setMostSearched(rows);
          setMostTotal(rows.length);
          setMostPage(1);
        });
      })
      .finally(() => setLoadingMore(false));
  }, [keyword]);

  const visible = useMemo(() => {
    const start = (page - 1) * VP;
    return results.slice(start, start + VP);
  }, [results, page]);

  const goSearch = (value) => {
    const q = value.trim();
    if (q) router.push(`/search?keyword=${encodeURIComponent(q)}`);
    else router.push('/search');
  };

  const loadMoreSearched = async () => {
    const next = mostPage + 1;
    setLoadingMore(true);
    try {
      const { items, total } = await fetchMostSearchedPage(next, 10);
      setMostSearched((prev) => [...prev, ...items]);
      setMostTotal(total);
      setMostPage(next);
    } finally {
      setLoadingMore(false);
    }
  };

  const showRecommended = !keyword;

  return (
    <div className="mainDiv pt-24 px-[4vw]">
          <p className="homeClass hidden md:block text-[#878787] pb-5">
            <Link href="/">{t('navigation.home')}</Link> /{' '}
            <span className="text-white capitalize">{t('navigation.search')}</span>
          </p>

          <div className="sticky top-24 md:top-[65px] z-10 pb-4 pt-3 bg-surface">
            <div className="relative">
              <span className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/assets/images/search.svg" alt="" className="w-5 h-5" />
              </span>
              <input
                type="text"
                placeholder={t('search.placeholder')}
                value={keyword}
                onChange={(e) => goSearch(e.target.value)}
                className="w-full bg-[#1a1a1a] border border-[#2a2a2a] rounded-[8px] text-white pl-12 py-3 focus:outline-none focus:border-demo-pink/40"
              />
              {keyword.length > 0 && (
                <button
                  type="button"
                  onClick={() => router.push('/search')}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-white transition"
                  aria-label="Clear"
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
                    item?.movieSeriesId?.name || item?.name || item?.title;
                  if (!label) return null;
                  return (
                    <button
                      key={item._id || label}
                      type="button"
                      className="text-white bg-[#1a1a1a] rounded-lg px-3 py-2 cursor-pointer hover:bg-[#2a2a2a] text-sm transition-colors capitalize"
                      onClick={() =>
                        router.push(`/search?keyword=${encodeURIComponent(label)}`)
                      }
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

          <div className="grid grid-cols-2 md:grid-cols-1 gap-5 my-6">
            {loading ? (
              <SearchSkeleton />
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
                onPageChange={setPage}
              />
            )}
          </div>
    </div>
  );
}
