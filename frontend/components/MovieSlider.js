import React, { useRef } from 'react';
import Link from 'next/link';
import MovieCard from './MovieCard';
import { ChevronLeftIcon, ChevronRightIcon } from './Icons';

export default function MovieSlider({ title, moreHref, moreText, movies = [], loading = false, cardVariant = 'slider' }) {
  const ref = useRef(null);

  const scroll = (dir) => {
    const el = ref.current;
    if (!el) return;
    el.scrollBy({ left: dir * (el.clientWidth * 0.8), behavior: 'smooth' });
  };

  return (
    <div className="w-full" style={{ padding: '0px 4vw' }}>
      <div className="flex justify-between items-center gap-3">
        <h2 className="font-bold text-white text-xl md:text-2xl capitalize">{title}</h2>
        <div className="flex gap-3 items-center shrink-0">
          {moreHref && (
            <Link
              href={moreHref}
              className="text-demo-pink text-sm hover:underline whitespace-nowrap"
            >
              {moreText}
            </Link>
          )}
          <div className="flex gap-4">
            <button
              type="button"
              onClick={() => scroll(-1)}
              className="bg-gray-500 bg-opacity-10 rounded-full w-8 h-8 flex items-center justify-center cursor-pointer transition duration-300 text-white"
              aria-label="Previous"
            >
              <ChevronLeftIcon />
            </button>
            <button
              type="button"
              onClick={() => scroll(1)}
              className="bg-gray-500 bg-opacity-10 rounded-full w-8 h-8 flex items-center justify-center cursor-pointer transition duration-300 text-white"
              aria-label="Next"
            >
              <ChevronRightIcon />
            </button>
          </div>
        </div>
      </div>
      <div ref={ref} className="flex overflow-x-auto main-scrollbar" style={{ padding: 9 }}>
        {loading &&
          Array.from({ length: 6 }).map((_, i) => (
            <div
              key={i}
              className="shrink-0 rounded-lg bg-[#1a1a1a] animate-pulse"
              style={{ width: 195, height: 350, marginRight: 20 }}
            />
          ))}
        {!loading &&
          movies.map((m) => <MovieCard key={m._id} movie={m} variant={cardVariant} />)}
      </div>
    </div>
  );
}
