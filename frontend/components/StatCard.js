import React from 'react';

// 复刻原版模块 8769：金币统计卡
export default function StatCard({ title, value }) {
  return (
    <div className="coin-stat bg-white/5 border border-white/10 rounded-2xl p-3 md:p-5 min-w-0">
      <p className="text-sm text-gray-300 break-words">{title}</p>
      <div className="flex flex-wrap items-center gap-1 md:gap-2 mt-2">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/assets/images/coin.png" alt="" width="20" height="20" className="shrink-0" />
        <strong className="text-xl md:text-2xl font-bold text-white break-all">{value ?? 0}</strong>
      </div>
    </div>
  );
}
