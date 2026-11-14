import React from 'react';

export default function EmptyState({ text, image = '/assets/images/nothing.webp', maxW = '240px' }) {
  return (
    <div className="flex flex-col items-center justify-center py-16">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={image} alt="" className="w-full" style={{ maxWidth: maxW }} />
      <h2 className="mt-4 text-white/70 font-normal">{text}</h2>
    </div>
  );
}
