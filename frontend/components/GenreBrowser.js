import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import MovieCard from './MovieCard';
import { useApp } from '../lib/store';
import { fetchGenreContent, fetchMediaCollectionPage, listCategory } from '../lib/api';

const VP = 10;
const PAGE_SIZE = 20;

// 把分类名转成 URL slug：`都市情感` -> `都市情感-movies`
export function categorySlug(name) {
  return `${String(name).replace(/\s+/g, '-')}-movies`;
}

// 解析 slug：`All-movies` -> { activeKey:'All', categoryId:null }
// `都市情感-movies` / `都市情感-<24hex>-movies` -> { activeKey, categoryId }
export function parseGenreSlug(raw) {
  if (!raw) return { activeKey: 'All', categoryId: null };
  let slug = String(raw);
  if (slug === 'All-movies') return { activeKey: 'All', categoryId: null };

  // 结尾可能是 -<24位hex>（分类 _id）
  const idMatch = slug.match(/-([0-9a-f]{24})(?:-movies)?$/i);
  let categoryId = null;
  if (idMatch) {
    categoryId = idMatch[1];
    slug = slug.slice(0, idMatch.index);
  }
  if (slug.endsWith('-movies')) slug = slug.slice(0, -'-movies'.length);
  const activeKey = slug.replace(/-/g, ' ');
  return { activeKey, categoryId };
}

export default function GenreBrowser({ initialSlug }) {
  const { t } = useApp();
  const router = useRouter();

  const [categories, setCategories] = useState([]);
  const [movies, setMovies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [catPage, setCatPage] = useState(1);
  const [hasMoreCats, setHasMoreCats] = useState(true);
  const [activeKey, setActiveKey] = useState('All');
  const [categoryId, setCategoryId] = useState(null);
  // 原版：仅有 slug（路由参数或 ?s=）时才请求影片；/genres 裸地址只出分类列表
  const [slugPresent, setSlugPresent] = useState(false);
  const sentinelRef = useRef(null);
  const initializedRef = useRef(false);
  const lastFetchKey = useRef('');

  // 初始 slug（来自路由）
  useEffect(() => {
    if (initializedRef.current) return;
    if (!router.isReady) return;
    const raw = initialSlug ?? router.query.s ?? router.query.slug ?? null;
    initializedRef.current = true;
    if (!raw) {
      // 线上实测（2026-11-14，轮询 12s 确认）：原版裸 /genres 永远停在加载骨架态，
      // 既不请求影片也不落回空态（?s=xxx 才解除）。此处如实复刻该行为。
      setSlugPresent(false);
      setActiveKey('All');
      setCategoryId(null);
      return;
    }
    const parsed = parseGenreSlug(Array.isArray(raw) ? raw[0] : raw);
    setSlugPresent(true);
    setActiveKey(parsed.activeKey);
    setCategoryId(parsed.categoryId);
  }, [router.isReady, initialSlug, router.query.s, router.query.slug]);

  // 分类列表（分页追加）
  const loadCategories = useCallback(async (pageNum, replace = false) => {
    const res = await listCategory(pageNum, PAGE_SIZE);
    const items = (res && (res.data || res.items)) || [];
    setCategories((prev) => {
      if (replace) return items;
      const seen = new Set(prev.map((c) => c._id));
      return [...prev, ...items.filter((c) => !seen.has(c._id))];
    });
    if (res && typeof res.total === 'number') {
      setHasMoreCats((replace ? items.length : categories.length + items.length) < res.total);
    } else {
      setHasMoreCats(items.length >= PAGE_SIZE);
    }
  }, [categories.length]);

  useEffect(() => {
    loadCategories(1, true);
  }, [loadCategories]);

  // 分类无限滚动
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return undefined;
    const ob = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting && hasMoreCats) {
        setCatPage((p) => {
          const next = p + 1;
          loadCategories(next);
          return next;
        });
      }
    });
    ob.observe(el);
    return () => ob.disconnect();
  }, [hasMoreCats, loadCategories]);

  // 影片列表
  // 对齐原版：全部 -> fetchMediaCollection?start=1&limit=50；分类 -> fetchGenreBasedMediaContent?categoryId=
  useEffect(() => {
    if (!initializedRef.current || !slugPresent) return;
    const cat = categories.find((c) => c && c.name === activeKey);
    const finalId = categoryId || (cat && cat._id) || null;
    const key = finalId || (activeKey === 'All' ? '__all__' : '__none__:' + activeKey);
    if (key === lastFetchKey.current) return;
    lastFetchKey.current = key;

    let alive = true;
    setLoading(true);
    setPage(1);

    const req = finalId
      ? fetchGenreContent(finalId)
      : activeKey === 'All'
        ? fetchMediaCollectionPage('', 50)
        : Promise.resolve({ status: false, videos: [] });

    req
      .then((res) => {
        if (!alive) return;
        const list = Array.isArray(res) ? res : (res && (res.videos || res.data)) || [];
        setMovies(list);
        setLoading(false);
      })
      .catch(() => {
        if (!alive) return;
        setMovies([]);
        setLoading(false);
      });
    return () => {
      alive = false;
      // reactStrictMode 下 effect 会「执行→清理→再执行」，若这里不重置守卫，
      // 第二次执行会被 lastFetchKey 挡掉，而第一次的 alive 已置 false，导致列表永不渲染
      lastFetchKey.current = '';
    };
  }, [slugPresent, activeKey, categoryId, categories]);

  const totalPages = Math.max(1, Math.ceil(movies.length / VP));
  const currentPage = Math.min(page, totalPages);
  const visible = movies.slice((currentPage - 1) * VP, currentPage * VP);

  const displayName =
    activeKey && activeKey !== 'All'
      ? activeKey
      : t('common.all');

  const selectCategory = (key, id) => {
    setActiveKey(key);
    setCategoryId(id || null);
    setSlugPresent(true);
    setPage(1);
    const slug = key === 'All' ? 'All-movies' : categorySlug(key);
    // 对齐原版：在 /genres 上点分类跳 /genres?s=<slug>，在 /movie-genres/[slug] 上跳 /movie-genres/<slug>
    if (router.pathname === '/genres') {
      router.push(`/genres?s=${encodeURIComponent(slug)}`, undefined, { scroll: false });
    } else {
      router.push(`/movie-genres/${encodeURIComponent(slug)}`, undefined, { scroll: false });
    }
  };

  return (
    <div className="mainDiv pt-24 px-[4vw]">
      <p className="homeClass text-[#878787] pb-5">
        <Link href="/">{t('common.home')}</Link> /{' '}
        <span className="text-white capitalize">{displayName}</span>
      </p>

      <div
        id="categoryScrollArea"
        className="mt-5 flex flex-wrap gap-2 md:gap-3 max-h-[130px] overflow-y-auto custom-scrollbar"
      >
        <button
          type="button"
          onClick={() => selectCategory('All', null)}
          className={`genre-button flex items-center gap-1.5 px-2.5 md:px-5 py-1 md:py-2 rounded-md md:rounded-lg text-sm md:text-base leading-none font-normal cursor-pointer transition ${
            activeKey === 'All'
              ? 'text-white bg-[#f5315e]'
              : 'text-white bg-[#272727] hover:bg-[#f5315e73]'
          }`}
        >
          {t('common.all')}
        </button>
        {categories.map((cat) => (
          <button
            key={cat._id}
            type="button"
            onClick={() => selectCategory(cat.name, cat._id)}
            className={`genre-button flex items-center gap-1.5 px-2.5 md:px-5 py-1 md:py-2 rounded-md md:rounded-lg text-sm md:text-base leading-none font-normal cursor-pointer transition ${
              activeKey === cat.name
                ? 'text-white bg-[#f5315e]'
                : 'text-white bg-[#272727] hover:bg-[#f5315e73]'
            }`}
          >
            {cat.name}
          </button>
        ))}
        {/* 线上实测：分类全部加载完（hasMoreCats=false）后原版不渲染该哨兵，
            否则 flex-wrap 会多出 8px 行距 + 1px 高度，整页高出 9px */}
        {hasMoreCats && <div ref={sentinelRef} className="w-full h-px" />}
      </div>

      <div className="flex items-center pt-6 mb-[13px]">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/assets/images/saveMovie.png" alt="" className="w-6 h-6 object-contain" />
        <h1 className="text-xl text-white font-bold ml-3 capitalize">
          {displayName} {t('common.movies')}
        </h1>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-1 gap-5">
        {loading &&
          // 线上实测：原版骨架固定 5 条（与 VP=10 无关），且移动/桌面两套占位同构渲染
          Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="w-full p-4 rounded-lg animate-pulse bg-transparent">
              <div className="flex flex-col gap-3 md:hidden">
                <div className="w-full aspect-[7/10] bg-[#0f0f0f] rounded-lg" />
                <div className="h-5 bg-[#0f0f0f] rounded w-3/4" />
              </div>
              <div className="hidden md:flex flex-row items-start gap-4 w-full">
                <div className="w-48 aspect-[2/3] flex-shrink-0 bg-[#0f0f0f] rounded-lg" />
                <div className="flex flex-col w-full justify-between gap-4">
                  <div className="space-y-3">
                    <div className="h-8 bg-[#0f0f0f] rounded w-3/4" />
                    <div className="h-4 bg-[#0f0f0f] rounded w-full" />
                    <div className="h-4 bg-[#0f0f0f] rounded w-3/4" />
                  </div>
                  <div className="flex gap-3">
                    <div className="h-12 w-36 bg-[#0f0f0f] rounded" />
                    <div className="h-12 w-40 bg-[#0f0f0f] rounded" />
                  </div>
                </div>
              </div>
            </div>
          ))}
        {!loading && slugPresent && visible.length === 0 && (
          <p className="text-white text-center col-span-full py-12">
            {t('common.noMoviesFound')}
          </p>
        )}
        {!loading &&
          visible.map((m) => <MovieCard key={m._id} movie={m} variant="row" />)}
      </div>

      <div className="pb-10 md:pb-[72px] pt-[30px]">
        {totalPages > 1 && (
          <div className="flex justify-center mt-4 items-center gap-1.5">
            <button
              type="button"
              disabled={currentPage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="px-3 py-1 rounded bg-[#FFFFFF1F] text-white disabled:opacity-40"
            >
              &lt;
            </button>
            {Array.from({ length: totalPages }).map((_, i) => (
              <button
                key={i}
                type="button"
                onClick={() => setPage(i + 1)}
                className={`px-3 py-1 rounded ${
                  currentPage === i + 1
                    ? 'text-red-600 bg-[rgba(255,61,93,0.20)]'
                    : 'bg-[#FFFFFF1F] text-white'
                }`}
              >
                {i + 1}
              </button>
            ))}
            <button
              type="button"
              disabled={currentPage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="px-3 py-1 rounded bg-[#FFFFFF1F] text-white disabled:opacity-40"
            >
              &gt;
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
