import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { useApp } from './store';
import { useUI } from './ui';
import { getWatchHistory, getResumeTime, saveResumeTime } from './watchHistory';
import { fetchMyList, toggleMyList, fetchMediaCollection } from './api';

const Collection = createContext(null);

// Lazily load once per route with save buttons, never once per card.
export function CollectionProvider({ children }) {
  const { user, t, showToast, isAnonymous } = useApp();
  const { openLogin } = useUI();
  const router = useRouter();
  const account = isAnonymous ? null : user?._id;
  const [revision, setRevision] = useState(0);
  const key = account ? account + ':' + revision + ':' + router.asPath : '';
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState([]);
  const pending = useRef(new Set());
  const active = useRef();
  active.current = { account, key };

  const load = useCallback(async () => {
    if (!key || pending.current.has(key)) return;
    pending.current.add(key);
    try {
      const result = await fetchMyList(account);
      if (!result?.status) throw new Error();
      if (active.current.key === key) setData({ key, rows: result.data || [] });
    } catch {
      if (active.current.key === key) setData({ key, rows: [], failed: true });
    } finally {
      pending.current.delete(key);
    }
  }, [key, account]);

  const current = data?.key === key ? data : null;
  const toggle = async (movie) => {
    if (!account) return openLogin(router.asPath);
    if (current?.failed || !current) return load();
    const id = movie._id;
    const requestKey = account + ':' + id;
    if (pending.current.has(requestKey)) return;
    pending.current.add(requestKey);
    setBusy((ids) => [...ids, requestKey]);
    try {
      const desired = !current.rows.some((item) => item._id === id);
      const result = await toggleMyList(id, account, desired);
      if (!result?.status) throw new Error();
      if (active.current.account !== account) return;
      // 写入期间若切换页面或列表正在重新读取，丢弃旧快照，让当前页重新取数。
      if (active.current.key !== key || pending.current.has(key)) {
        setRevision((v) => v + 1);
        return;
      }
      const saved = result.data.inList;
      setData((prev) => {
        if (prev?.key !== key) return prev;
        const others = prev.rows.filter((row) => row._id !== id);
        return { key, rows: saved ? [movie, ...others] : others };
      });
      showToast(t(saved ? 'home.saved' : 'home.removed'));
    } catch {
      if (active.current.key === key) {
        showToast(t('content.loadFailed'), 'error');
        await load();
      }
    } finally {
      pending.current.delete(requestKey);
      setBusy((ids) => ids.filter((item) => item !== requestKey));
    }
  };

  return (
    <Collection.Provider value={{ account, load, current, busy, toggle }}>
      {children}
    </Collection.Provider>
  );
}

export function useCollection() {
  const { account, load, current, busy, toggle } = useContext(Collection);
  useEffect(() => {
    if (account && !current) load();
  }, [account, current, load]);
  return {
    rows: current?.rows || [],
    saved: (id) => !!current?.rows.some((row) => row._id === id),
    failed: current?.failed,
    loading: !!account && !current,
    busy: (id) => busy.includes(account + ':' + id),
    toggle,
    reload: load,
  };
}


export function useRecentTitles() {
  const { user, isAnonymous, mounted, locale } = useApp();
  const id = user?._id;
  const owner = id || 'guest';
  const [data, setData] = useState(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!mounted) return;
    let alive = true;
    const local = getWatchHistory(id).map((item) => ({
      ...item,
      currentWatchTime: getResumeTime(item.videoId, id),
    }));
    setData({ owner, rows: local, loading: !!id && !isAnonymous });
    if (!id || isAnonymous) return;
    fetchMediaCollection(id).then((res) => {
      if (!alive) return;
      if (!res?.status) throw new Error();
      const remote = res.videos || [];
      const removed = new Set(res.removedVideoIds || []);
      const byVideo = new Map(remote.filter((row) => row.videoId).map((row) => [row.videoId, row]));
      // 视频可能已调集或移到另一部剧，按当前归属合并，同时保留本机观看时间和断点。
      const aligned = local.filter((row) => !removed.has(row.videoId)).map((row) => {
        const current = byVideo.get(row.videoId);
        return current ? { ...current, watchedAt: row.watchedAt, currentWatchTime: row.currentWatchTime } : row;
      });
      const sorted = [...remote, ...aligned].sort((a, b) =>
        (Date.parse(b.watchedAt) || 0) - (Date.parse(a.watchedAt) || 0));
      const unique = new Map();
      for (const entry of sorted) {
        if (entry._id && !unique.has(entry._id)) unique.set(entry._id, entry);
      }
      setData({ owner, rows: [...unique.values()] });
    }).catch(() => {
      if (alive) setData({ owner, rows: local, failed: true });
    });
    return () => { alive = false; };
  }, [id, isAnonymous, owner, mounted, locale, attempt]);

  const rows = data?.owner === owner ? data.rows : [];
  return {
    rows, loading: data?.owner !== owner || data.loading,
    failed: data?.owner === owner && data.failed,
    reload: () => setAttempt((n) => n + 1),
    resume(entry) {
      if (entry.videoId && Number.isFinite(entry.currentWatchTime)) {
        // 面板打开后，另一标签页可能已回看或看完同一集，以观看时间为准。
        const latest = getWatchHistory(id).find((row) => row?.videoId === entry.videoId);
        if (Date.parse(latest?.watchedAt) > (Date.parse(entry.watchedAt) || 0)) return;
        saveResumeTime(entry.videoId, id, entry.currentWatchTime);
      }
    },
  };
}
