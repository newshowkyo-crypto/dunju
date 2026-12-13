import { useEffect } from 'react';

// Only restore a position when returning through browser history, never on a fresh link.
// Keep coordinates in this tab's memory and re-fetch the current catalog before scrolling.
let origin;
let returning;

const locationKey = () => window.location.pathname + window.location.search;

export function rememberCatalog(event) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const link = event.currentTarget;
  const grid = link.closest('.movies-grid-section');
  const rail = link.closest('.shelf-rail');
  origin = {
    key: locationKey(),
    loaded: grid?.querySelectorAll('.film-card').length || 0,
    top: window.scrollY,
    left: rail?.scrollLeft,
    index: [...document.querySelectorAll('.film-link')].indexOf(link),
  };
}

export function catalogReturnCount() {
  return returning?.loaded || 0;
}

export function useCatalogReturn() {
  useEffect(() => {
    let observer;
    let timeout;
    const stop = () => {
      observer?.disconnect();
      clearTimeout(timeout);
      returning = null;
    };
    const restore = () => {
      stop();
      if (!origin || origin.key !== locationKey()) return;
      const point = origin;
      returning = origin;
      origin = null;
      observer = new MutationObserver(() => {
        const link = document.querySelectorAll('.film-link')[point.index];
        if (!link || document.querySelectorAll('.movies-grid-section .film-card').length < point.loaded) return;
        stop();
        requestAnimationFrame(() => {
          if (!link.isConnected || point.key !== locationKey()) return;
          const rail = link.closest('.shelf-rail');
          if (rail && point.left != null) rail.scrollLeft = point.left;
          window.scrollTo(0, point.top);
          link.focus({ preventScroll: true });
        });
      });
      observer.observe(document.body, { childList: true, subtree: true });
      timeout = setTimeout(stop, 8000);
    };
    window.addEventListener('popstate', restore);
    window.addEventListener('pointerdown', stop);
    return () => {
      stop();
      window.removeEventListener('popstate', restore);
      window.removeEventListener('pointerdown', stop);
    };
  }, []);
}
