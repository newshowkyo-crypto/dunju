import React, { useCallback, useEffect, useState } from 'react';
import MovieGrid from '../components/MovieGrid';
import { useApp } from '../lib/store';
import { fetchTrendingPage } from '../lib/api';

export default function RankingPage() {
  const { t } = useApp();
  const [items, setItems] = useState([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setReady(true);
    fetchTrendingPage(1)
      .then(({ rows, hasMore }) => {
        setItems(rows);
        setHasMore(hasMore);
      })
      .finally(() => setLoading(false));
  }, []);

  const loadMore = useCallback(() => {
    const next = page + 1;
    setLoadingMore(true);
    fetchTrendingPage(next)
      .then(({ rows, hasMore: more }) => {
        setPage(next);
        setHasMore(more);
        setItems((prev) => {
          const seen = new Set(prev.map((m) => m._id));
          return [...prev, ...rows.filter((m) => !seen.has(m._id))];
        });
      })
      .finally(() => setLoadingMore(false));
  }, [page]);

  if (!ready) return null;

  return (
    <div className="min-h-screen">
        <main
          id="primary"
          className="site-main py-[72px] pb-10"
          style={{ position: 'relative', zIndex: 2 }}
        >
            <div className="sliders-container space-y-8 pt-[36px]">
              <MovieGrid
                title={t('navigation.ranking')}
                variant="ranking"
                items={items}
                loading={loading}
                hasMore={hasMore}
                onLoadMore={loadMore}
                loadingMore={loadingMore}
              />
            </div>
        </main>
    </div>
  );
}
