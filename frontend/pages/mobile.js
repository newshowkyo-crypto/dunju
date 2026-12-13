import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useApp } from '../lib/store';
import { useSiteBrand } from '../lib/brand';
import { assetUrl, fetchTrendingPage } from '../lib/api';
import { downloadLinks } from '../lib/download';
import { Cover, displayMovie } from '../components/MovieCard';

function AppStoreButton({ t, url }) {
  if (!url) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-block w-full sm:w-auto"
    >
      <span className="w-full sm:w-auto flex items-center justify-center gap-4 px-6 py-3 sm:px-8 sm:py-4 bg-black border border-pink-500/60 rounded-2xl hover:border-pink-500 transition-all shadow-[0px_4px_24px_rgba(136,0,76,0.4)]">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/assets/images/appStore.svg" alt="" className="w-8 h-8" />
        <span className="text-start">
          <span className="block text-xs text-white/80">{t('profile.downloadOnThe')}</span>
          <span className="block text-xl font-semibold text-white">{t('profile.appStore')}</span>
        </span>
      </span>
    </a>
  );
}

function GooglePlayButton({ t, url }) {
  if (!url) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-block w-full sm:w-auto"
    >
      <span className="w-full sm:w-auto flex items-center justify-center gap-4 px-6 py-3 sm:px-8 sm:py-4 bg-black border border-purple-600/60 rounded-2xl hover:border-purple-500 transition-all shadow-[0px_4px_24px_rgba(172,30,196,0.4)]">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/assets/images/playStoree.svg" alt="" className="w-8 h-8" />
        <span className="text-start">
          <span className="block text-xs text-white/80 uppercase">{t('profile.getItOn')}</span>
          <span className="block text-xl font-semibold text-white">{t('profile.googlePlay')}</span>
        </span>
      </span>
    </a>
  );
}

export default function Mobile() {
  const { t, locale, settings, settingsFailed, reloadSettings } = useApp();
  const { name, logo } = useSiteBrand(settings);
  const [movies, setMovies] = useState([]);
  const { ios, android, available } = downloadLinks(settings);
  const brand = name || t('appName');
  useEffect(() => {
    let stale = false;
    fetchTrendingPage(1, 4).then(({ rows }) => {
      if (!stale) setMovies(rows.slice(0, 4).map(displayMovie));
    }).catch(() => { if (!stale) setMovies([]); });
    return () => { stale = true; };
  }, [locale]);
  return <div className="mobile-landing">
    <section>
      <small>{brand}</small>
      <h1>{t('profile.experienceStories')}<br />{t('profile.onTheGo')}</h1>
      {settingsFailed ? <p role="alert">{t('content.loadFailed')}{' '}
        <button className="reader-retry" onClick={reloadSettings}>{t('common.retry')}</button></p>
        : !settings ? <p className="mobile-checking" role="status">{t('common.loading')}</p>
        : available ? <>
          <p>{t('profile.mobileDesc', { appName: brand })}</p>
          <div className="mobile-stores">
            <AppStoreButton t={t} url={ios} />
            <GooglePlayButton t={t} url={android} />
          </div>
        </> : <p>{t('download.webOnly')}</p>}
      <Link className={available ? 'viewer-secondary' : 'viewer-primary'} href="/">{t('download.continue')}</Link>
    </section>
    <div className="mobile-device" aria-hidden="true">
      <div><img src={assetUrl(logo) || '/assets/brand/lume.svg'} alt="" width="26" height="26"
        onError={(e) => { if (e.currentTarget.getAttribute('src') !== '/assets/brand/lume.svg') e.currentTarget.src = '/assets/brand/lume.svg'; }} />
        <strong>{brand}</strong>
      </div>
      {movies.length ? <>
        <Cover movie={movies[0]} priority className="mobile-poster" />
        <b>{movies[0].name}</b>
        <div>{movies.slice(1).map((m) => <Cover key={m._id} movie={m} />)}</div>
      </> : <div className="mobile-emblem"><img src="/assets/brand/lume.svg" alt="" /></div>}
    </div>
  </div>;
}
