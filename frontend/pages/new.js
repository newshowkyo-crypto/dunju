import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useApp } from '../lib/store';
import { fetchLatestContentPage, fetchTrendingPage } from '../lib/api';
import MovieCard from '../components/MovieCard';

const tabs = { week: 'home.recent', rank: 'home.popular', upcoming: 'newHot.comingSoon' };

export default function NewPage() {
  const { t, locale } = useApp();
  const router = useRouter();
  const tab = Object.hasOwn(tabs, router.query.tab) ? router.query.tab : 'week';
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!router.isReady) return;
    let alive = true;
    setLoading(true);
    setFailed(false);
    const request = tab === 'rank' ? fetchTrendingPage(1, 10) : fetchLatestContentPage(1, '', 50);
    request.then(({ ok, rows }) => {
      if (!ok) throw new Error();
      if (alive) setItems(tab === 'upcoming'
        ? rows.filter((m) => m.releaseDate && Date.parse(m.releaseDate) > Date.now()) : rows);
    }).catch(() => { if (alive) setFailed(true); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [router.isReady, tab, retry, locale]);

  return (
    <div className="browse-catalog new-catalog">
      <div className="filter-summary">
        <h1>{t('nav.newHot')}</h1>
        <Link href="/search">{t('navigation.search')}</Link>
      </div>
      <nav aria-label={t('nav.newHot')} className="release-tabs">
        {Object.entries(tabs).map(([key, label]) =>
          <Link key={key} aria-current={tab === key ? 'page' : undefined}
            href={{ pathname: '/new', query: { ...router.query, tab: key } }} shallow>{t(label)}</Link>
        )}
      </nav>
      {loading ? <section className="release-grid" role="status">
        <span className="sr-only">{t('common.loading')}</span>
        {Array.from({ length: 14 }, (_, index) =>
          <div key={index} className="release-placeholder" aria-hidden="true"><div className="film-art" /><span /></div>)}
      </section> :
        failed ? <div role="alert" className="catalog-alert">{t('content.loadFailed')}
          <button onClick={() => setRetry((n) => n + 1)}>{t('common.retry')}</button></div> :
        !items.length ? <div className="catalog-empty">
          <p>{t(tab === 'upcoming' ? 'newHot.soonEmpty' : 'newPage.empty')}</p>
          <Link href="/genres?s=All-movies">{t('newHot.browseAll')}</Link>
        </div> :
        <div className="release-grid">
          {items.map((m, i) => <MovieCard key={m._id} movie={m} variant="release" rank={tab === 'rank' ? i + 1 : undefined} />)}
        </div>}
    </div>
  );
}
