import React from 'react';

// 复刻原版模块 8769：金币统计卡
export default function StatCard({ title, value }) {
  return (
    <div className="bg-white/5 border border-white/10 rounded-2xl p-5">
      <p className="text-sm text-gray-400">{title}</p>
      <div className="flex items-center gap-2 mt-2">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/assets/images/coin.png" alt="" width="20" height="20" className="shrink-0" />
        <h3 className="text-2xl font-bold text-white">{value ?? 0}</h3>
      </div>
    </div>
  );
}
