import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useApp } from '../lib/store';
import { useUI } from '../lib/ui';
import { fetchAdReward, fetchDailyReward } from '../lib/api';

// 复刻原版模块 8170 + 7524（仪表盘）
export default function Dashboard() {
  const { t, user, isAuth, mounted } = useApp();
  const { openLogin } = useUI();
  const [streak, setStreak] = useState(0);
  const [adsWatched, setAdsWatched] = useState(0);

  useEffect(() => {
    if (!isAuth) {
      openLogin('/dashboard');
      return;
    }
    fetchDailyReward().then((res) => {
      if (res && res.status) setStreak(res.streak || 0);
    });
    fetchAdReward().then((res) => {
      if (res && res.status) setAdsWatched(res?.userWatchAds?.count || 0);
    });
  }, [isAuth, user?._id, openLogin]);

  if (!mounted || !isAuth) return null;

  const stats = [
    { label: t('account.coins'), value: user?.coin ?? 0, color: 'text-demo-pink' },
    { label: t('account.rewardCoins'), value: user?.rewardCoin ?? 0, color: 'text-white' },
    { label: t('dashboard.checkInStreak'), value: streak, color: 'text-amber-400' },
    { label: t('dashboard.adsWatched'), value: adsWatched, color: 'text-white' },
  ];

  return (
    <div className="px-[4vw] md:px-8 py-6 max-w-3xl mx-auto">
      <div className="mb-6">
        <Link href="/account" className="text-white/50 text-sm hover:text-white mb-2 inline-block">
          ← {t('common.back')}
        </Link>
        <h1 className="text-2xl md:text-3xl font-bold">{t('dashboard.title')}</h1>
        <p className="text-white/50 text-sm mt-1">{t('dashboard.subtitle')}</p>
      </div>

      <div className="grid grid-cols-2 gap-4 mb-8">
        {stats.map((s) => (
          <div key={s.label} className="rounded-2xl border border-white/10 bg-surface-elevated p-5">
            <p className={`text-2xl font-bold ${s.color}`}>{s.value}</p>
            <p className="text-xs text-white/50 mt-2">{s.label}</p>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Link href="/rewards" className="rounded-xl border border-white/10 p-4 hover:border-demo-pink/40 transition">
          <p className="font-semibold">🎁 {t('dashboard.dailyRewards')}</p>
          <p className="text-sm text-white/50 mt-1">{t('dashboard.dailyRewardsDesc')}</p>
        </Link>
        <Link href="/account/wallet" className="rounded-xl border border-white/10 p-4 hover:border-demo-pink/40 transition">
          <p className="font-semibold">🪙 {t('dashboard.topUp')}</p>
          <p className="text-sm text-white/50 mt-1">{t('dashboard.topUpDesc')}</p>
        </Link>
        <Link href="/my-list" className="rounded-xl border border-white/10 p-4 hover:border-demo-pink/40 transition">
          <p className="font-semibold">☆ {t('myList.title')}</p>
          <p className="text-sm text-white/50 mt-1">{t('dashboard.savedDramas')}</p>
        </Link>
        <Link href="/share" className="rounded-xl border border-white/10 p-4 hover:border-demo-pink/40 transition">
          <p className="font-semibold">👥 {t('share.title')}</p>
          <p className="text-sm text-white/50 mt-1">{t('dashboard.inviteBonus')}</p>
        </Link>
      </div>
    </div>
  );
}
