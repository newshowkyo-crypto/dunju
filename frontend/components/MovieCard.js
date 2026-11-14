import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useApp } from '../lib/store';
import { assetUrl, toggleMyList, episodeHref } from '../lib/api';
import { PlayIcon, StarIcon, InviteIcon } from './Icons';
import MemberBadge, { isVipSeries } from './MemberBadge';

export function LanguageBadge({ name }) {
  if (!name) return null;
  return (
    <div className="absolute top-0 right-0 rounded-lg flex gap-[5px] items-center px-1.5 py-1 text-[11px] text-white capitalize m-1.5 bg-[#00000075] backdrop-blur-[6px] shadow-[0_0_12px_0_#00000066]">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/assets/images/language.svg" alt="" className="w-3 h-3" />
      {name}
    </div>
  );
}

function Overlay({ movie, onPlay, onToggleList, onInvite, inList, t }) {
  return (
    <div className="absolute inset-0 flex items-end justify-center opacity-0 md:group-hover:opacity-100 transition-all duration-300 ease-out rounded-lg bg-gradient-to-t from-black/90 via-black/60 to-black/30 backdrop-blur-sm pointer-events-none md:pointer-events-auto">
      <div className="w-full h-[55%] rounded-b-lg p-3 flex flex-col justify-between translate-y-4 md:group-hover:translate-y-0 transition-transform duration-300 ease-out">
        <div className="flex flex-col gap-1.5 cursor-pointer" onClick={onPlay}>
          <h6 className="leading-5 font-medium text-white capitalize line-clamp-1">
            {movie.name}
          </h6>
          <p className="text-[12px] text-[#e6e6e6b9] leading-snug line-clamp-5">
            {movie.description || ''}
          </p>
        </div>
        <div className="flex justify-between gap-3">
          <button
            type="button"
            onClick={onPlay}
            className="flex-1 flex items-center justify-center gap-1 px-3 py-1.5 text-sm font-medium text-white rounded-md hover:brightness-110 transition"
            style={{
              background: 'linear-gradient(90deg, rgb(245, 49, 94), rgb(245, 49, 94), rgb(255, 81, 44))',
            }}
          >
            <PlayIcon />
            {t('movieDetails.play')}
          </button>
          <button
            type="button"
            onClick={onToggleList}
            className="transition bg-white/10 px-2 rounded cursor-pointer z-50 text-white hover:scale-110"
            title={inList ? t('movieDetails.removeFromMyList') : t('movieDetails.addToMyList')}
          >
            <StarIcon className={inList ? 'text-[#ff5a78]' : ''} />
          </button>
          <button
            type="button"
            onClick={onInvite}
            className="text-white bg-white/10 px-2 rounded hover:scale-110 transition cursor-pointer"
            title={t('share.title')}
          >
            <InviteIcon />
          </button>
        </div>
      </div>
    </div>
  );
}

export default function MovieCard({ movie, variant = 'grid', rank, inList = false, dimTitle = false }) {
  const { t, user, showToast } = useApp();
  const router = useRouter();
  const [listed, setListed] = useState(inList);
  const poster = assetUrl(movie.thumbnail || movie.banner || '');
  const languageName = movie?.language?.name || movie?.languageName || '';
  const categoryName = movie?.category?.name || movie?.categoryName || '';

  const goPlay = () => {
    router.push(episodeHref(movie, 1));
  };

  const onToggleList = async (e) => {
    e.stopPropagation();
    if (!user) {
      showToast(t('movieDetails.pleaseLoginToAddToList'), 'error');
      return;
    }
    const res = await toggleMyList(movie._id, user?._id);
    if (res && res.status) {
      setListed((v) => !v);
      showToast(listed ? t('movieDetails.remove') : t('movieDetails.add'), 'success');
    } else {
      showToast((res && res.message) || t('common.tryAgain'), 'error');
    }
  };

  const onInvite = (e) => {
    e.stopPropagation();
    router.push('/share');
  };

  if (variant === 'slider') {
    return (
      <div className="swiper-slide flex flex-col mt-[14px]" style={{ width: 195, marginRight: 20 }}>
        <div className="relative rounded-lg transition-transform duration-300 group will-change-transform transform-gpu md:hover:scale-100 md:hover:z-20">
          <div className="relative overflow-hidden rounded-lg aspect-[7/10] sm:aspect-[6/8]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={poster}
              alt={movie.name}
              className="w-full h-full object-cover rounded-lg transition-transform duration-300"
            />
            <Overlay
              movie={movie}
              onPlay={goPlay}
              onToggleList={onToggleList}
              onInvite={onInvite}
              inList={listed}
              t={t}
            />
          </div>
        </div>
        <div className="my-1 relative">
          <h3
            onClick={goPlay}
            className="text-lg font-medium text-white mb-2 line-clamp-2 transition-opacity duration-500 min-h-[3.5rem] capitalize cursor-pointer"
          >
            {movie.name}
          </h3>
        </div>
      </div>
    );
  }

  if (variant === 'rank') {
    return (
      <div className="mt-2 rounded-lg cursor-pointer bg-[#151515] lg:bg-transparent">
        <div
          className="md:hidden flex gap-3 p-2 rounded-lg bg-[#151515] cursor-pointer"
          onClick={goPlay}
        >
          <div className="relative w-[90px] h-[130px] min-w-[90px] rounded-lg overflow-hidden">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={poster} alt={movie.name} className="w-full h-full object-cover rounded-lg" />
            <MemberBadge show={isVipSeries(movie)} />
          </div>
          <div className="flex flex-col justify-start flex-1 min-w-0">
            <h3 className="text-white font-semibold text-[15px] line-clamp-2 capitalize">
              {movie.name}
            </h3>
            {movie.description && (
              <p className="text-white/60 text-xs mt-1 line-clamp-3">{movie.description}</p>
            )}
            {(categoryName || languageName) && (
              <p className="text-gray-400 inline py-1 px-2 rounded-xl text-xs mt-2 capitalize bg-[#0a0a0a] w-fit">
                {categoryName}
                {categoryName && languageName && <span className="mx-1">•</span>}
                {languageName}
              </p>
            )}
          </div>
        </div>
        <div className="hidden md:block relative md:mb-2 hover:scale-100 transition-transform duration-500 group">
          <div className="movie-grid-item relative mb-1 aspect-[7/10] h-[170px] w-full md:h-auto">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={poster}
              alt={movie.name}
              className="w-full h-full object-cover rounded-t-lg md:rounded-lg cursor-pointer"
              onClick={goPlay}
            />
            <MemberBadge show={isVipSeries(movie)} />
            <LanguageBadge name={languageName} />
            <Overlay
              movie={movie}
              onPlay={goPlay}
              onToggleList={onToggleList}
              onInvite={onInvite}
              inList={listed}
              t={t}
            />
          </div>
        </div>
        <div className="hidden md:block movie-grid-item-info p-2 md:p-0">
          <h3
            className="text-base md:text-lg font-bold text-white line-clamp-2 overflow-hidden capitalize"
            title={movie.name}
          >
            {dimTitle ? '' : movie.name}
          </h3>
        </div>
      </div>
    );
  }

  if (variant === 'continue') {
    return (
      <div className="swiper-slide flex flex-col mt-[14px]" style={{ width: 195, marginRight: 20 }}>
        <div className="w-full flex gap-2 items-center cursor-pointer" onClick={goPlay}>
          <div className="relative w-[75px] h-[120px] min-w-[75px] rounded-md overflow-hidden shrink-0">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={poster} alt={movie.name} className="w-full h-full object-cover rounded-md" />
          </div>
          <div className="flex flex-col flex-1 min-w-0">
            <h3 className="text-white text-sm capitalize font-semibold line-clamp-2">
              {movie.name}
            </h3>
            <p className="text-white/50 text-xs capitalize font-medium line-clamp-3 my-1.5">
              {movie.description || ''}
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (variant === 'gridNew') {
    return (
      <div className="mt-2 rounded-lg cursor-pointer bg-[#151515] lg:bg-transparent">
        <div className="block relative md:mb-2 hover:scale-100 transition-transform duration-500 group">
          <div className="movie-grid-item relative mb-1 aspect-[7/10]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={poster}
              alt={movie.name}
              className="w-full h-full object-cover rounded-t-lg md:rounded-lg cursor-pointer"
            />
            <MemberBadge show={isVipSeries(movie)} />
            <Overlay
              movie={movie}
              onPlay={goPlay}
              onToggleList={onToggleList}
              onInvite={onInvite}
              inList={listed}
              t={t}
            />
          </div>
        </div>
        <div className="block movie-grid-item-info p-2 md:p-0">
          <h3
            className="text-base md:text-lg font-bold text-white line-clamp-2 overflow-hidden capitalize"
            title={movie.name}
          >
            {movie.name}
          </h3>
        </div>
      </div>
    );
  }

  if (variant === 'poster') {
    return (
      <div
        className="mt-2 rounded-lg cursor-pointer bg-[#151515] lg:bg-transparent"
        onClick={goPlay}
      >
        <div className="block relative md:mb-2 hover:scale-100 transition-transform duration-500 group">
          <div className="movie-grid-item relative mb-1 aspect-[7/10]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={poster}
              alt={movie.name}
              className="w-full h-full object-cover rounded-t-lg md:rounded-lg cursor-pointer"
              onClick={goPlay}
            />
            <MemberBadge show={isVipSeries(movie)} />
            <LanguageBadge name={languageName} />
            <Overlay
              movie={movie}
              onPlay={goPlay}
              onToggleList={onToggleList}
              onInvite={onInvite}
              inList={listed}
              t={t}
            />
          </div>
        </div>
        <div className="block movie-grid-item-info p-2 md:p-0">
          <h3
            className="text-base md:text-lg font-bold text-white line-clamp-2 overflow-hidden capitalize"
            title={movie.name}
          >
            {dimTitle ? '' : movie.name}
          </h3>
        </div>
      </div>
    );
  }

  if (variant === 'row') {
    return (
      <div className="flex flex-col sm:flex-row items-start md:gap-5 w-full transition-colors rounded-lg bg-[#1f1f1f] md:bg-transparent">
        <div
          className="w-full sm:w-48 relative md:w-44 lg:w-44 aspect-video sm:aspect-[2/3] flex-shrink-0 cursor-pointer"
          onClick={goPlay}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={poster}
            alt={movie.name}
            className="w-full h-full object-cover rounded-t-lg shadow-lg"
          />
          <LanguageBadge name={languageName} />
        </div>
        <div className="flex flex-col w-full min-h-full justify-between gap-4 p-2 md:p-0">
          <div className="space-y-2 sm:space-y-3">
            <h2
              className="text-base md:text-2xl font-semibold text-white line-clamp-2 cursor-pointer capitalize"
              onClick={goPlay}
            >
              {movie.name}
            </h2>
            <div className="hidden md:flex flex-wrap gap-3 text-gray-400">
              <span className="flex items-center gap-1 text-sm sm:text-base">
                <PlayIcon className="w-4 h-4 sm:w-5 sm:h-5" />
                {movie.views || movie.totalViews || 0}
              </span>
            </div>
            <p className="text-gray-400 hidden md:block text-sm sm:text-base line-clamp-3">
              {movie.description || ''}
            </p>
          </div>
          <div className="hidden md:flex flex-wrap gap-2 sm:gap-3">
            <button
              type="button"
              onClick={goPlay}
              className="flex items-center gap-2 px-4 sm:px-6 py-2 rounded-md text-white text-sm sm:text-base font-medium hover:brightness-110 transition"
              style={{
                background:
                  'linear-gradient(90deg, rgb(245, 49, 94), rgb(245, 49, 94), rgb(255, 81, 44))',
              }}
            >
              <PlayIcon className="w-4 h-4 sm:w-5 sm:h-5" />
              {t('movieDetails.play')}
            </button>
            <button
              type="button"
              onClick={onToggleList}
              className={`flex items-center gap-2 bg-white/10 hover:bg-white/20 transition-colors px-4 sm:px-6 py-2 rounded-md text-sm sm:text-base font-medium ${
                listed ? 'text-yellow-500' : 'text-white'
              }`}
            >
              <StarIcon className="w-4 h-4 sm:w-5 sm:h-5" />
              <span className="hidden sm:inline text-white">
                {listed ? t('movieDetails.remove') : t('movieDetails.addToMyList')}
              </span>
              <span className="sm:hidden text-white">
                {listed ? t('movieDetails.remove') : t('movieDetails.add')}
              </span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  // grid
  return (
    <div className="mt-2 bg-[#151515] md:bg-transparent rounded-lg cursor-pointer overflow-visible">
      <div className="relative md:mb-2 transition-all duration-500 ease-out group will-change-transform hover:z-20">
        <div className="movie-grid-item relative mb-1 aspect-[7/10] h-[170px] w-full md:h-auto">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={poster}
            alt={movie.name}
            className="w-full h-full object-cover rounded-t-lg md:rounded-lg"
          />
          <MemberBadge show={isVipSeries(movie)} />
          <Overlay
            movie={movie}
            onPlay={goPlay}
            onToggleList={onToggleList}
            onInvite={onInvite}
            inList={listed}
            t={t}
          />
        </div>
      </div>
      <div className="movie-grid-item-info p-2 md:p-0">
        <h3
          className="text-base md:text-lg font-bold text-white line-clamp-2 overflow-hidden capitalize md:min-h-[3.5rem]"
          title={movie.name}
        >
          <span className="md:hidden">{movie.name}</span>
          <span className="hidden md:block">{movie.name}</span>
        </h3>
      </div>
    </div>
  );
}
