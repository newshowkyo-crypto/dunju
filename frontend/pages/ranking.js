import React from 'react';
import { PagedCatalog } from '../components/MovieGrid';
import { useApp } from '../lib/store';
import { fetchTrendingPage } from '../lib/api';

export default function RankingPage() {
  const { t, locale } = useApp();
  return (
    <div id="primary" className="browse-catalog">
      <PagedCatalog key={locale} title={t('navigation.ranking')} fetchPage={fetchTrendingPage} variant="ranking" />
    </div>
  );
}
