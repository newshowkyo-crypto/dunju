import React from 'react';
import { useApp } from '../lib/store';
import { assetUrl } from '../lib/api';

export default function UserBar({ right }) {
  const { user } = useApp();
  const name = user?.name || user?.userName || 'Guest';
  const uid = user?.uniqueId || user?.uid || '';
  const avatar = assetUrl(user?.image || '/assets/images/profileImage.png');
  return (
    <div
      className="flex justify-between items-start md:items-center bg-[#0f0f0f] px-[4vw] py-4 gap-4 md:gap-0"
      style={{ background: 'radial-gradient(circle at center, black, #0f0f0f)' }}
    >
      <div className="flex items-center gap-3 min-w-0">
        <div className="w-10 h-10 rounded-full overflow-hidden shrink-0">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={avatar} alt="" className="w-full h-full object-cover" />
        </div>
        <div className="min-w-0">
          <h1 className="text-sm sm:text-base md:text-xl font-semibold truncate">{name}</h1>
          {uid !== '' && (
            <span className="text-xs sm:text-sm font-medium text-[#7b7b7b] block truncate">
              UID: {uid}
            </span>
          )}
        </div>
      </div>
      <div className="flex flex-col items-start md:items-end text-sm sm:text-base md:text-lg">
        {right}
      </div>
    </div>
  );
}
