import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { useApp } from './store';
import { useUI } from './ui';
import { fetchMyList, toggleMyList } from './api';

const Collection = createContext(null);

// Lazily load once per route with save buttons, never once per card.
export function CollectionProvider({ children }) {
  const { user, t, showToast } = useApp();
  const { openLogin } = useUI();
  const router = useRouter();
  const account = user?._id;
  const key = account ? account + ':' + router.asPath : '';
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState([]);
  const pending = useRef(new Set());
  const active = useRef(key);
  active.current = key;

  const load = useCallback(async () => {
    if (!key || pending.current.has(key)) return;
    pending.current.add(key);
    try {
      const result = await fetchMyList(account);
      if (!result?.status) throw new Error();
      if (active.current === key) setData({ key, rows: result.data || [] });
    } catch {
      if (active.current === key) setData({ key, rows: [], failed: true });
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
      const result = await toggleMyList(id, account);
      if (!result?.status) throw new Error();
      if (active.current !== key) return;
      const saved = result.data.inList;
      setData((prev) => {
        if (prev?.key !== key) return prev;
        const others = prev.rows.filter((row) => row._id !== id);
        return { key, rows: saved ? [movie, ...others] : others };
      });
      showToast(t(saved ? 'home.saved' : 'home.removed'));
    } catch {
      if (active.current === key) {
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
    failed: current?.failed,
    loading: !!account && !current,
    busy: (id) => busy.includes(account + ':' + id),
    toggle,
    reload: load,
  };
}
