import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import MovieCard from './MovieCard';
import { useApp } from '../lib/store';

export function Arrow({ back }) {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <path d={back ? 'm15 5-7 7 7 7' : 'm9 5 7 7-7 7'} />
  </svg>;
}

export default function MovieSlider({ title, movies = [], moreHref, moreText, rank = false, loading = false, cardVariant = 'grid' }) {
  const { t, lang } = useApp();
  const rail = useRef(null);
  const [bounds, setBounds] = useState({ start: true, end: false, rtl: false });

  useEffect(() => {
    const el = rail.current;
    if (!el) return;
    const read = () => {
      const left = Math.abs(el.scrollLeft);
      const start = left < 2;
      const end = left + el.clientWidth >= el.scrollWidth - 2;
      const rtl = getComputedStyle(el).direction === 'rtl';
      setBounds((prev) => prev.start === start && prev.end === end && prev.rtl === rtl ? prev : { start, end, rtl });
    };
    const resize = new ResizeObserver(read);
    resize.observe(el);
    el.addEventListener('scroll', read, { passive: true });
    read();
    return () => {
      el.removeEventListener('scroll', read);
      resize.disconnect();
    };
  }, [lang, loading, movies.length]);

  if (!movies.length && !loading) return null;
  const move = (step) => rail.current.scrollBy({
    left: step * rail.current.clientWidth * .88 * (bounds.rtl ? -1 : 1),
    behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
  });

  return (
    <section className="shelf" aria-label={title} aria-busy={loading}>
      <div className="shelf-head">
        <h2 dir="auto">{title}</h2>
        {moreHref && <Link href={moreHref} prefetch={false}>{moreText || t('home.seeAll')}<Arrow back={bounds.rtl} /></Link>}
        {!(bounds.start && bounds.end) && !loading && <div>
          <button type="button" disabled={bounds.start} aria-label={t('home.previous') + ' · ' + title}
            onClick={() => move(-1)}><Arrow back={!bounds.rtl} /></button>
          <button type="button" disabled={bounds.end} aria-label={t('home.next') + ' · ' + title}
            onClick={() => move(1)}><Arrow back={bounds.rtl} /></button>
        </div>}
      </div>
      <div ref={rail} className="shelf-rail no-scrollbar">
        {loading ? Array.from({ length: 6 }, (_, index) =>
          <div className="film-art" key={index} aria-hidden="true" />)
          : movies.map((movie, i) => <MovieCard key={movie._id} movie={movie} variant={cardVariant} rank={rank ? i + 1 : null} />)}
      </div>
    </section>
  );
}
