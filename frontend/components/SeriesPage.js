import React, { useCallback } from 'react';
import { fetchFilterContent } from '../lib/api';
import { useApp } from '../lib/store';
import { PagedCatalog } from './MovieGrid';

export default function SeriesPage({ categoryId, memberOnly }) {
  const { locale } = useApp();
  const fetchPage = useCallback((page) => fetchFilterContent({
    page, memberOnly, categories: categoryId ? [categoryId] : [], sortBy: 'popular',
  }), [categoryId, memberOnly]);
  return <PagedCatalog key={JSON.stringify([categoryId, memberOnly, locale])} fetchPage={fetchPage} variant="series" />;
}
