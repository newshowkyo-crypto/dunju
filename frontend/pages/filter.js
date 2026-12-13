import React, { useCallback } from 'react';
import { useRouter } from 'next/router';
import Link from 'next/link';
import { PagedCatalog } from '../components/MovieGrid';
import { useApp } from '../lib/store';
import { fetchFilterContent } from '../lib/api';

export default function FilterPage() {
  const { t, locale, mounted } = useApp();
  const { query, isReady } = useRouter();
  const categories = String(query.categories || '');
  const languages = String(query.languages || '');
  const sortBy = ['popular', 'latest'].includes(query.sortBy) ? query.sortBy : '';
  const filtered = categories || languages || sortBy;
  const fetchPage = useCallback((page) => fetchFilterContent({
    page, categories: categories.split(',').filter(Boolean), languages: languages.split(',').filter(Boolean),
    sortBy: sortBy || 'popular',
  }), [categories, languages, sortBy]);

  return (
    <div id="primary" className="browse-catalog">
      <div className="filter-summary">
        <h1>{t(filtered ? 'filter.filteredResults' : 'filter.discoverTitle')}</h1>
        {filtered && <Link href="/filter">{t('filter.reset')}</Link>}
      </div>
      {!filtered && <p className="filter-subtitle">{t('filter.discoverSubtitle')}</p>}
      {mounted && isReady && <PagedCatalog key={JSON.stringify([categories, languages, sortBy, locale])}
        fetchPage={fetchPage} variant="poster" />}
    </div>
  );
}
