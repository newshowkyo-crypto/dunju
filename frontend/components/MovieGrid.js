import React, { useEffect, useState } from 'react';
import { catalogReturnCount } from '../lib/catalogReturn';
import MovieCard from './MovieCard';
import { useApp } from '../lib/store';

function GridSkeleton() {
  return (
    <div className="movies-grid-section px-[4vw]">
      <div className="h-8 bg-[#0f0f0f] rounded w-48 mb-6 animate-pulse" />
      <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7 gap-3">
        {[...Array(14)].map((_, i) => (
          <div key={i} className="mt-2">
            <div className="aspect-[7/10] bg-[#0f0f0f] rounded-lg animate-pulse mb-2" />
            <div className="h-6 bg-[#0f0f0f] rounded w-3/4 animate-pulse" />
          </div>
        ))}
      </div>
    </div>
  );
}

function GridEmpty() {
  const { t } = useApp();
  return (
    <div className="px-[4vw] min-h-[50vh] flex items-center justify-center">
      <div className="text-center max-w-lg">
        <h3 className="text-xl md:text-2xl font-bold">{t('home.emptyTitle')}</h3>
        <p className="mt-2 text-sm text-white/60">{t('home.emptySubtitle')}</p>
      </div>
    </div>
  );
}

/**
 * 原版 MovieGrid（模块 47）：
 * variant = ranking | poster，title 默认仅桌面端显示，支持 hasMore 加载更多。
 * 悬停时标题隐藏、Overlay 显现（与原版一致）。
 */
export default function MovieGrid({
  title,
  titleClassName = 'text-xl md:text-2xl font-bold text-white mb-6 px-[4vw]',
  items = [],
  loading,
  hasMore,
  onLoadMore,
  failed,
  loadingMore,
  variant = 'ranking',
  gridGap = 'gap-3',
}) {
  const { t } = useApp();

  const cards = items.filter((m) => m && m._id);
  const isRanking = variant === 'ranking';

  if (loading) return <GridSkeleton />;
  if (!cards.length && !failed) return <GridEmpty />;

  const gridClass = isRanking
    ? 'grid-cols-1 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7'
    : variant === 'series' ? 'grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7'
    : 'grid-cols-2 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7';

  return (
    <div className="movies-grid-section">
      {title && <h2 className={titleClassName}>{title}</h2>}
      <div className={`grid ${gridClass} ${gridGap} px-[4vw]`}>
        {cards.map((m, i) => (
          <MovieCard key={m._id} movie={m} variant={isRanking ? 'rank' : variant} rank={isRanking ? i + 1 : null} />
        ))}
      </div>
      {failed && <div className="catalog-alert" role="alert">{t('content.loadFailed')}<button onClick={onLoadMore}>{t('common.retry')}</button></div>}
      {!failed && hasMore && (
        <div className="flex justify-center mt-8">
          <button
            type="button"
            onClick={onLoadMore}
            disabled={loadingMore}
            className="text-white px-8 py-3 rounded-lg transition-colors bg-[#FFFFFF0F] border border-[#FFFFFF33] disabled:opacity-60"
          >
            {t(loadingMore ? 'common.loading' : 'home.moreMovies')}
          </button>
        </div>
      )}
    </div>
  );
}


// Ignore old requests on a filter change or after navigation. Retry the same page on failure.
export function PagedCatalog({ fetchPage, title, variant }) {
  const [items, setItems] = useState([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setFailed(false);
    fetchPage(page).then(({ rows, ok, hasMore }) => {
      if (!alive) return;
      if (!ok) throw new Error();
      setItems((prev) => {
        const seen = new Set(prev.map((m) => m._id));
        return [...prev, ...rows.filter((m) => !seen.has(m._id))];
      });
      setHasMore(hasMore);
    }).catch(() => { if (alive) setFailed(true); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [page, retry, fetchPage]);

  useEffect(() => {
    if (!loading && !failed && hasMore && items.length < catalogReturnCount()) {
      setPage((n) => n + 1);
    }
  }, [loading, failed, hasMore, items.length]);

  return <MovieGrid title={title} variant={variant} items={items}
    loading={loading && page === 1} loadingMore={loading} hasMore={hasMore} failed={failed}
    onLoadMore={() => failed ? setRetry((n) => n + 1) : setPage((n) => n + 1)} />;
}
