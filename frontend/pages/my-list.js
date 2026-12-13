import EmptyState from '../components/EmptyState';
import React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import AccountLayout from '../components/AccountLayout';
import { Cover, displayMovie } from '../components/MovieCard';
import { useApp } from '../lib/store';
import { useUI } from '../lib/ui';
import { useCollection, useRecentTitles } from '../lib/collection';
import { episodeHref } from '../lib/api';
import { saveResumeTime } from '../lib/watchHistory';
import { PlayIcon } from '../components/Icons';

function timeLabel(seconds) {
  const n = Math.floor(seconds);
  return Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0');
}

export default function MyListPage() {
  const { t, mounted, user, isAnonymous } = useApp();
  const { openLogin } = useUI();
  const router = useRouter();
  const recent = router.query.tab === 'history';
  const history = useRecentTitles();
  const collection = useCollection();
  const { rows, failed, loading, reload } = recent ? history : collection;
  const guest = !user?._id || isAnonymous;

  return (
    <AccountLayout active="library">
      <section className="library-page">
        <header>
          <h1>{t(recent ? 'myList.historyTitle' : 'myList.title')}</h1>
          {!recent && !loading && !failed && !guest && <span>{t('myList.collectionCount', { count: rows.length })}</span>}
        </header>
        <nav className="library-tabs" aria-label={t('myList.title')}>
          <Link shallow href="/my-list" aria-current={!recent ? 'page' : undefined}>{t('dashboard.myList')}</Link>
          <Link shallow href="/my-list?tab=history" aria-current={recent ? 'page' : undefined}>{t('dashboard.history')}</Link>
        </nav>
        {failed && <div className="catalog-alert" role="alert">
          {t('content.loadFailed')}<button onClick={reload}>{t('common.retry')}</button>
        </div>}
        {(!mounted || loading) && !rows.length ? <p role="status" className="catalog-empty">{t('common.loading')}</p>
          : !rows.length && !failed ? (
            <EmptyState text={t(recent ? 'myList.noHistory' : guest ? 'myList.signInHint' : 'myList.noSaved')}>
              {!recent && guest && <button onClick={() => openLogin(router.asPath)}>{t('myList.signIn')}</button>}
              <Link href="/genres">{t('myList.browse')}</Link>
            </EmptyState>
          ) : (
            <div className="library-grid">
              {rows.map((entry) => {
                const film = displayMovie(entry);
                const episode = entry.currentEpisode || 1;
                return (
                  <article key={film._id}>
                    <Link prefetch={false} className="library-link" href={episodeHref(film, episode)}
                      onClick={() => {
                        if (recent && entry.videoId && Number.isFinite(entry.currentWatchTime)) {
                          saveResumeTime(entry.videoId, user?._id, entry.currentWatchTime);
                        }
                      }}>
                      <div className="film-art">
                        <Cover movie={film} />
                        <span className="library-play"><PlayIcon />
                          {recent && entry.currentWatchTime > 0 && timeLabel(entry.currentWatchTime)}
                        </span>
                      </div>
                      <h2>{film.name}</h2>
                      {recent && <p>{t('navigation.playedToEpisode', { episode })}</p>}
                    </Link>
                    {!recent && <button type="button" className="library-remove"
                      disabled={collection.busy(film._id)} onClick={() => collection.toggle(film)}
                      aria-label={t('movieDetails.removeFromMyList') + ' · ' + film.name}>
                      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                        <path d="m5 5 14 14M19 5 5 19"/>
                      </svg>
                    </button>}
                  </article>
                );
              })}
            </div>
          )}
      </section>
    </AccountLayout>
  );
}
