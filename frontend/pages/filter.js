import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/router';
import MovieGrid from '../components/MovieGrid';
import { useApp } from '../lib/store';
import { fetchFilterContent } from '../lib/api';

function asArray(v) {
  if (!v) return [];
  const arr = Array.isArray(v) ? v : [v];
  // 线上实测：`?categories=`（空值）在原版视同「无筛选」，不能计入 hasFilter
  return arr.filter((s) => String(s).trim() !== '');
}

export default function FilterPage() {
  const { t } = useApp();
  const router = useRouter();

  const [items, setItems] = useState([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [ready, setReady] = useState(false);

  const categories = useMemo(() => asArray(router.query.categories), [router.query.categories]);
  const languages = useMemo(() => asArray(router.query.languages), [router.query.languages]);
  const sortBy = typeof router.query.sortBy === 'string' ? router.query.sortBy.trim() : '';
  const filters = useMemo(
    () => ({ categories, languages, sortBy }),
    [categories, languages, sortBy]
  );

  useEffect(() => {
    setReady(true);
  }, []);

  useEffect(() => {
    if (!router.isReady || !ready) return;
    setPage(1);
    setLoading(true);
    fetchFilterContent({ page: 1, ...filters })
      .then(({ rows, hasMore }) => {
        setItems(rows);
        setHasMore(hasMore);
      })
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router.isReady, ready, filters.categories, filters.languages, filters.sortBy]);

  const loadMore = useCallback(() => {
    const next = page + 1;
    setLoadingMore(true);
    fetchFilterContent({ page: next, ...filters })
      .then(({ rows, hasMore: more }) => {
        setPage(next);
        setHasMore(more);
        setItems((prev) => {
          const seen = new Set(prev.map((m) => m._id));
          return [...prev, ...rows.filter((m) => !seen.has(m._id))];
        });
      })
      .finally(() => setLoadingMore(false));
  }, [page, filters]);

  if (!ready) return null;

  const hasFilter = categories.length > 0 || languages.length > 0 || !!sortBy;

  return (
    <div className="min-h-screen">
      <main
        id="primary"
        className="site-main bg-black pb-10 md:pb-[72px]"
        style={{ position: 'relative', zIndex: 2 }}
      >
        <div className="sliders-container space-y-8 pt-[36px]">
          {hasFilter ? (
            <MovieGrid
              title={t('filter.filteredResults')}
              titleClassName="text-2xl font-bold text-white mb-6 px-[4vw]"
              variant="poster"
              items={items}
              loading={loading}
              hasMore={hasMore}
              onLoadMore={loadMore}
              loadingMore={loadingMore}
            />
          ) : (
            // 线上实测（2026-11-14）：原版裸 /filter 渲染 discoverSubtitle 空态块；
            // 其 getFilterContent 接口在原版 81 端口返回 404（路由不存在），
            // 因此原版该页永远不会出现影片网格。此处按原版可见渲染对齐。
            <div className="px-[4vw] py-16 text-center text-white/50">
              <p>{t('filter.discoverSubtitle')}</p>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
