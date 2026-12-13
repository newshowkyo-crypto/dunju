import React, { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import AccountLayout from '../components/AccountLayout';
import { useApp } from '../lib/store';
import { api, episodeHref, fetchMyList, toggleMyList } from '../lib/api';
import { getWatchHistory } from '../lib/watchHistory';

// 复刻原版模块 4912（我的列表 / 观看历史）

function PlayIcon({ className = 'w-8 h-8' }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" fill="none" viewBox="0 0 18 18" className={className}>
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M4.5 3.75v10.5c0 1.035 1.132 1.672 2.017 1.134l8.25-5.25c.826-.502.856-1.69.056-2.233L6.573 2.651C5.682 2.053 4.5 2.701 4.5 3.75"
        clipRule="evenodd"
      />
    </svg>
  );
}

function CloseIcon({ className = 'w-4 h-4' }) {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={className}>
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  );
}

// 原版集合网格 m
function CollectionGrid({ userCollection, showCount = false, onRemove }) {
  const router = useRouter();
  const { t } = useApp();

  const handlePlay = (item) => {
    const series = item.movieSeries || item;
    const episode = item.currentEpisode || 1;
    router.push(episodeHref({ _id: series._id, name: series.name || item.name }, episode));
  };

  return (
    <div className="md:pl-[40px] px-2 md:pr-2">
      {showCount && <span className="text-white text-sm">{t('myList.collectionCount', { count: userCollection.length })}</span>}
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-[20px] mt-1">
        {userCollection.map((item, index) => {
          const series = item.movieSeries || item;
          const thumb = series?.thumbnail || item.thumbnail;
          const name = series?.name || item.name;
          return (
            <div key={item._id || series?._id || index}>
              <div className="relative text-white rounded-md overflow-hidden group">
                <div className="relative aspect-[3/4]">
                  <img
                    src={thumb}
                    alt={name}
                    className="object-cover group-hover:scale-110 transition duration-500 w-full h-full"
                  />
                  <div className="absolute inset-0 flex items-center justify-center bg-black bg-opacity-20 opacity-0 group-hover:opacity-100 transition-opacity">
                    <div className="w-full h-full flex items-center justify-center relative">
                      {onRemove && (
                        <button
                          type="button"
                          className="absolute top-2 right-2 bg-black/50 rounded-full p-1.5 hover:bg-black/70"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRemove(item);
                          }}
                          aria-label={t('movieDetails.remove')}
                        >
                          <CloseIcon />
                        </button>
                      )}
                      <button
                        type="button"
                        className="text-white rounded-full p-3 bg-black/50 hover:bg-black/70"
                        onClick={() => handlePlay(item)}
                        aria-label={t('movieDetails.play')}
                      >
                        <PlayIcon />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
              <div className="p-2 text-white">
                <h5 className="text-lg truncate font-normal">{name}</h5>
                {item.totalEpisodes ? (
                  <span className="text-sm truncate block">
                    <span className="text-red-500">EP.{item.currentEpisode || 1} </span>/ EP.{item.totalEpisodes}
                  </span>
                ) : item.currentEpisode ? (
                  <span className="text-sm text-gray-400 truncate block">
                    {t('navigation.playedToEpisode', { episode: item.currentEpisode })}
                  </span>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function EmptyState() {
  const { t } = useApp();
  return (
    <div className="flex flex-col items-center justify-center py-16">
      <img src="/assets/images/nothing.webp" alt="" className="max-w-[240px] w-full" />
      <h2 className="mt-4 text-white/70 font-normal">{t('myList.nothingYet')}</h2>
    </div>
  );
}

// 我的列表
function MyListTab() {
  const { t, user, isAuth } = useApp();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!isAuth || !user?._id || user?.isAnonymouse) {
      setItems([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await fetchMyList(user._id);
      if (res && res.status) {
        const list = res.data || res.videos || [];
        setItems(
          list.map((item) => ({
            ...item,
            movieSeries: item.movieSeries || item,
            currentEpisode: item.currentEpisode || 1,
            totalEpisodes: item.totalEpisodes || item.movieSeries?.totalEpisodes,
          }))
        );
      } else {
        setItems([]);
      }
    } catch (e) {
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [isAuth, user?._id, user?.isAnonymouse]);

  useEffect(() => {
    load();
  }, [load]);

  const remove = async (item) => {
    if (!user?._id) return;
    const seriesId = item.movieSeries?._id || item._id;
    try {
      await toggleMyList(seriesId, user._id);
      setItems((prev) => prev.filter((row) => (row.movieSeries?._id || row._id) !== seriesId));
    } catch (e) {
      console.error('Remove from list failed:', e);
    }
  };

  if (loading) return <p className="text-white/50 text-center py-16">{t('common.loading')}</p>;
  if (items.length === 0) return <EmptyState />;
  return <CollectionGrid userCollection={items} onRemove={remove} />;
}

// 观看历史（服务端 + 本地合并去重）
function HistoryTab() {
  const { t, user } = useApp();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    (async () => {
      setLoading(true);
      const local = getWatchHistory(user?._id);
      if (user?._id && !user?.isAnonymouse) {
        try {
          const res = await api.get(
            `/api/client/movieSeries/fetchMediaCollection?userId=${user._id}`
          );
          const videos = (res && (res.videos || res.data)) || [];
          if (res && res.status && videos.length) {
            const serverItems = videos.map((v) => ({
              _id: v._id,
              name: v.name,
              thumbnail: v.thumbnail,
              currentEpisode: v.currentEpisode || 1,
              totalEpisodes: v.totalEpisodes,
              movieSeries: { _id: v._id, name: v.name, thumbnail: v.thumbnail },
            }));
            const seen = new Set();
            const merged = [...serverItems, ...local].filter((item) => {
              const id = item.movieSeries?._id || item._id;
              if (seen.has(id)) return false;
              seen.add(id);
              return true;
            });
            if (!alive) return;
            setItems(merged);
            setLoading(false);
            return;
          }
        } catch (e) {
          /* fall through to local */
        }
      }
      if (!alive) return;
      setItems(local);
      setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, [user?._id, user?.isAnonymouse]);

  if (loading) return <p className="text-white/50 text-center py-16">{t('common.loading')}</p>;
  if (items.length === 0) return <EmptyState />;
  return <CollectionGrid userCollection={items} showCount={false} />;
}

export default function MyListPage() {
  const { t } = useApp();
  const [tab, setTab] = useState('mylist');

  const btnClass = (key) =>
    `flex-1 py-2 rounded-xl text-sm font-semibold transition ${
      tab === key
        ? 'bg-gradient-to-r from-[#ff5a78] to-[#ff3f60] text-white'
        : 'text-gray-300 hover:bg-white/5'
    }`;

  return (
    <AccountLayout active="library">
      <div className="w-full max-w-[1100px] mx-auto px-4 lg:px-6 lg:pt-0 pb-24 lg:pb-8">
        <div className="mt-28 lg:mt-0 flex gap-2 rounded-2xl bg-white/5 border border-white/10 p-2">
          <button type="button" onClick={() => setTab('mylist')} className={btnClass('mylist')}>
            {t('dashboard.myList')}
          </button>
          <button type="button" onClick={() => setTab('history')} className={btnClass('history')}>
            {t('dashboard.history')}
          </button>
        </div>
        <div className="mt-4">{tab === 'mylist' ? <MyListTab /> : <HistoryTab />}</div>
      </div>
    </AccountLayout>
  );
}
