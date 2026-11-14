import React from 'react';
import { useApp } from '../lib/store';

// 复刻原版模块 1716：会员角标（皇冠 + home.memberBadge 文案）。
// 原版导出三个成员：CrownIcon(o)、默认 MemberBadge(r)、isVipSeries(s)。
export function CrownIcon({ className = 'series-badge__ico' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294z" />
      <path d="M5 21h14" />
    </svg>
  );
}

// 与原版 s() 等价：剧集自身或内嵌 movieSeries 任一 vipUnlock 即为会员专属
export function isVipSeries(s) {
  return !!(s?.vipUnlock || s?.movieSeries?.vipUnlock);
}

// 与原版 r() 等价：show=false 返回 null；wrap=true 时外层套 series-tile__top
export default function MemberBadge({ show, wrap = true, className = '' }) {
  const { t } = useApp();
  if (!show) return null;
  const span = (
    <span className={`series-badge series-badge--member${className ? ' ' + className : ''}`}>
      <CrownIcon />
      {t('home.memberBadge')}
    </span>
  );
  return wrap ? <div className="series-tile__top">{span}</div> : span;
}
