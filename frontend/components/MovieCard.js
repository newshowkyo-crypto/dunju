import React, { useState } from 'react';
import Link from 'next/link';
import { useApp } from '../lib/store';
import { useCollection } from '../lib/collection';
import { assetUrl, episodeHref } from '../lib/api';
import { rememberCatalog } from '../lib/catalogReturn';
import { PlayIcon } from './Icons';
import MemberBadge, { isVipSeries } from './MemberBadge';

export function displayMovie(movie) {
  const local = movie.localized;
  return {
    ...movie,
    name: local?.name || movie.name,
    description: local?.description || movie.description,
    thumbnail: local?.thumbnail || movie.thumbnail,
    banner: local?.banner || movie.banner,
    categoryName: movie.categoryName || movie.category?.name ||
      (typeof movie.category === 'string' ? movie.category : ''),
  };
}

export function Cover({ movie, priority = false, className = '' }) {
  const [failed, setFailed] = useState('');
  const src = assetUrl(movie.thumbnail || movie.banner);
  if (!src || failed === src) {
    return <span className={`cover-placeholder ${className}`} aria-hidden="true"><PlayIcon /></span>;
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img className={className} src={src} alt="" loading={priority ? 'eager' : 'lazy'}
      fetchpriority={priority ? 'high' : 'auto'} decoding="async" onError={() => setFailed(src)} />
  );
}

export function SaveMovie({ movie, label = false }) {
  const { t } = useApp();
  const { rows, toggle, loading, busy, failed } = useCollection();
  const saved = rows.some((item) => item._id === movie._id);
  const action = failed ? t('common.retry') : t(saved ? 'movieDetails.removeFromMyList' : 'movieDetails.addToMyList');
  return (
    <button className="film-save" type="button" disabled={loading || busy(movie._id)}
      aria-pressed={saved} title={action} aria-label={action + ' · ' + movie.name}
      onClick={() => toggle(movie)}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
        <path d={failed ? 'M4 11a8 8 0 1 1 2 7M4 4v7h7' : saved ? 'm4 12 5 5L20 6' : 'M5 12h14M12 5v14'} />
      </svg>
      {label && <span>{failed ? action : t(saved ? 'home.inList' : 'home.save')}</span>}
    </button>
  );
}

export default function MovieCard({ movie, variant = 'grid', rank }) {
  const { t, showToast, locale } = useApp();
  const share = async () => {
    const url = new URL('/' + locale + '/series/' + movie._id, window.location.origin).href;
    try {
      if (navigator.share) return await navigator.share({ title: film.name, url });
      await navigator.clipboard.writeText(url);
      showToast(t('common.copied'));
    } catch (err) {
      if (err.name !== 'AbortError') showToast(t('common.copyFailed'), 'error');
    }
  };
  const film = displayMovie(movie);
  const language = movie.language?.name || movie.languageName;
  const row = variant === 'row' || variant === 'continue';
  return (
    <article className={`film-card film-card--${variant}`}>
      <Link prefetch={false} href={variant === 'series' ? '/series/' + film._id : episodeHref(film, 1)} className="film-link" onClick={rememberCatalog}
        aria-label={variant === 'series' ? film.name : `${rank ? rank + '. ' : ''}${film.name} · ${t('movieDetails.play')}`}>
        <div className="film-art">
          <Cover movie={film} />
          <MemberBadge show={isVipSeries(movie)} />
          {rank != null && <b className="film-rank">{rank}</b>}
          <span className="film-play"><PlayIcon /></span>
        </div>
        <div className="film-copy">
          <h3 title={film.name}>{film.name}</h3>
          {(row || rank || variant === 'release') && <>
            <small>{[film.categoryName, language].filter(Boolean).join(' · ')}</small>
            {film.description && <p>{film.description}</p>}
          </>}
          {(row || variant === 'release') && <span className="film-start"><PlayIcon />{t('movieDetails.play')}</span>}
        </div>
      </Link>
      <SaveMovie movie={film} />
      <button type="button" className="film-share" onClick={share} aria-label={t('share.title') + ' · ' + film.name}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="m8 10 8-4M8 14l8 4" /><circle cx="5" cy="12" r="3"/><circle cx="19" cy="5" r="3"/><circle cx="19" cy="19" r="3"/>
        </svg>
      </button>
    </article>
  );
}
