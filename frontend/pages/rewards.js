import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useApp } from '../lib/store';
import { useUI } from '../lib/ui';
import { adWatchReward, dailyCheckIn, fetchAdReward, fetchDailyReward, fetchProfile } from '../lib/api';

// 复刻原版模块 7695 + 4080（奖励中心）

const DAY_STYLES = {
  today: {
    bg: 'bg-[#f14b8f]',
    badge: 'bg-[#ff6ea9]',
    badgeText: 'text-white',
    dateText: 'text-white',
  },
  completed: {
    bg: 'bg-white',
    badge: 'bg-[#d1fae5]',
    badgeText: 'text-[#065f46]',
    dateText: 'text-[#374151]',
  },
  lost: {
    bg: 'bg-[#ffe4e6]',
    badge: 'bg-[#fecaca]',
    badgeText: 'text-[#991b1b]',
    dateText: 'text-[#b91c1c]',
  },
  upcoming: {
    bg: 'bg-[#f3f4f6]',
    badge: 'bg-[#e5e7eb]',
    badgeText: 'text-[#6b7280]',
    dateText: 'text-[#6b7280]',
  },
};

function DayCard({ day, t }) {
  const s = DAY_STYLES[day.status];
  const badge = day.status === 'lost' ? t('rewards.lost') : `+${day.coins}`;
  return (
    <div
      className={`${s.bg} rounded-2xl min-w-[72px] sm:min-w-[90px] h-[100px] sm:h-[120px] flex flex-col justify-between shrink-0`}
    >
      <div className={`${s.badge} rounded-t-2xl py-1 text-center`}>
        <span className={`text-sm font-bold ${s.badgeText}`}>{badge}</span>
      </div>
      <div className="flex justify-center py-1">
        {day.status === 'lost' ? (
          <svg className="w-8 h-8" viewBox="0 0 34 34" fill="none" aria-hidden="true">
            <circle cx="17" cy="17" r="15.7" stroke="#FF8585" strokeWidth="2.5" />
            <path d="M12 12l10 10M22 12l-10 10" stroke="#FF8585" strokeWidth="2.5" strokeLinecap="round" />
          </svg>
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img src="/assets/images/coinFrame.svg" alt="" className="w-8 sm:w-10" />
        )}
      </div>
      <div className={`text-sm font-semibold text-center mb-2 ${s.dateText}`}>
        {day.status === 'today' ? t('profile.today') : day.dateLabel}
      </div>
    </div>
  );
}

// 模拟广告弹层（原版模块 4080；无 IAA SDK 时展示）
function AdModal({ open, seconds }) {
  const { t } = useApp();
  const [left, setLeft] = useState(seconds);

  useEffect(() => {
    if (!open) return;
    setLeft(seconds);
    const timer = setInterval(() => {
      setLeft((v) => (v <= 1 ? (clearInterval(timer), 0) : v - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [open, seconds]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[80] bg-black/90 flex flex-col items-center justify-center px-6">
      <div className="w-full max-w-sm rounded-2xl border border-white/10 bg-[#1a1a1a] p-8 text-center">
        <p className="text-lg font-bold mb-2">{t('rewards.watchAd')}</p>
        <p className="text-white/50 text-sm mb-6">{t('rewards.simulatedAd')}</p>
        <div className="w-16 h-16 mx-auto rounded-full border-4 border-demo-pink border-t-transparent animate-spin mb-4" />
        <p className="text-demo-pink text-2xl font-bold">{left > 0 ? left : '✓'}</p>
      </div>
    </div>
  );
}

export default function Rewards() {
  const { t, user, isAuth, setUser, showToast, mounted } = useApp();
  const { openLogin } = useUI();
  const [daily, setDaily] = useState([]);
  const [streak, setStreak] = useState(0);
  const [ads, setAds] = useState([]);
  const [adCount, setAdCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [checkingIn, setCheckingIn] = useState(false);
  const [adOpen, setAdOpen] = useState(false);
  const [watchingId, setWatchingId] = useState(null);
  const [message, setMessage] = useState('');

  const load = async () => {
    if (!user?._id) return;
    setLoading(true);
    try {
      const [dailyRes, adRes] = await Promise.all([fetchDailyReward(), fetchAdReward()]);
      if (dailyRes?.status) {
        setDaily(dailyRes.data || []);
        setStreak(dailyRes.streak || 0);
      }
      if (adRes?.status) {
        setAds(adRes.data || []);
        setAdCount(adRes?.userWatchAds?.count || 0);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isAuth) {
      openLogin('/rewards');
      return;
    }
    load();
  }, [isAuth, user?._id, openLogin]);

  if (!mounted || !isAuth) return null;

  const today = (() => {
    const d = new Date().getDay();
    return d === 0 ? 7 : d;
  })();

  const days = daily.map((item) => {
    let status = 'upcoming';
    if (item.isCheckIn) status = 'completed';
    else if (item.day === today) status = 'today';
    else if (item.day < today) status = 'lost';
    return {
      day: item.day,
      coins: item.reward,
      status,
      dateLabel: `${t('profile.day')} ${item.day}`,
      isCheckIn: item.isCheckIn,
    };
  });

  const todayReward = daily.find((item) => item.day === today);

  const checkIn = async () => {
    if (!todayReward || todayReward.isCheckIn) return;
    setCheckingIn(true);
    setMessage('');
    try {
      const res = await dailyCheckIn(user._id, todayReward.reward);
      if (res?.status) {
        const text = t('rewards.coinsEarned', { coins: todayReward.reward });
        setMessage(text);
        showToast(text, 'success');
        const profile = await fetchProfile(user._id);
        if (profile?.status && profile?.data) setUser(profile.data);
        await load();
      } else {
        const text = res?.message || t('rewards.checkInFailed');
        setMessage(text);
        showToast(text, 'error');
      }
    } catch (e) {
      const text = e?.response?.data?.message || t('rewards.checkInFailed');
      setMessage(text);
      showToast(text, 'error');
    } finally {
      setCheckingIn(false);
    }
  };

  const watchAd = async (ad) => {
    setWatchingId(ad._id);
    setMessage('');
    setAdOpen(true);
    try {
      // 模拟广告播放 3 秒（无 IAA/GPT SDK 时的降级方案）
      await new Promise((r) => setTimeout(r, 3000));
      const res = await adWatchReward(user._id, ad.coinEarnedFromAd);
      if (res?.status) {
        const text = t('rewards.coinsEarned', { coins: ad.coinEarnedFromAd });
        setMessage(text);
        showToast(text, 'success');
        const profile = await fetchProfile(user._id);
        if (profile?.status && profile?.data) setUser(profile.data);
        await load();
      } else {
        const msg = res?.message || '';
        setMessage(
          msg.toLowerCase().includes('limit') ? t('rewards.adLimitReached') : msg || t('rewards.adRewardFailed')
        );
      }
    } catch (e) {
      const msg = e?.message || '';
      if (msg === 'ad_closed') setMessage(t('rewards.adClosed'));
      else if (['no_ad_unit', 'gpt_load_failed', 'slot_define_failed', 'ad_empty', 'ad_show_failed'].includes(msg))
        setMessage(t('rewards.adLoadFailed'));
      else setMessage(e?.response?.data?.message || t('rewards.adRewardFailed'));
    } finally {
      setAdOpen(false);
      setWatchingId(null);
    }
  };

  return (
    <div className="relative min-h-screen overflow-hidden bg-[#120308]">
      <AdModal open={adOpen} seconds={3} />

      <div className="absolute inset-0 pointer-events-none">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/assets/images/rewardBg.png"
          alt=""
          className="absolute top-0 left-1/2 -translate-x-1/2 w-[140%] sm:w-full h-[50vh] md:h-auto object-cover opacity-90 [mask-image:linear-gradient(to_bottom,black_0%,black_75%,transparent_100%)]"
        />
      </div>

      <div className="relative max-w-6xl md:mx-auto px-4 sm:px-6 md:px-8 py-20 md:py-24">
        <div className="md:text-center my-8 md:my-12">
          <p className="text-white/70 text-sm md:text-base">{t('rewards.streak')}</p>
          <h1 className="text-4xl md:text-5xl font-bold text-white mt-2">{streak}</h1>
          <p className="text-white/50 text-sm mt-2">
            {t('rewards.adsToday')}: {adCount}
          </p>
        </div>

        {message && (
          <div className="mb-6 p-3 rounded-lg bg-demo-pink/20 border border-demo-pink/40 text-sm text-center max-w-lg mx-auto">
            {message}
          </div>
        )}

        <section className="rounded-3xl border border-white/10 bg-black/30 p-6 space-y-6 mb-10">
          <h2 className="text-lg font-bold text-center text-white">{t('rewards.dailyCheckIn')}</h2>
          {loading ? (
            <p className="text-center text-white/50">{t('common.loading')}</p>
          ) : (
            <div className="flex justify-center gap-2 sm:gap-3 overflow-x-auto main-scrollbar pb-2">
              {days.map((d) => (
                <DayCard key={d.day} day={d} t={t} />
              ))}
            </div>
          )}
          <button
            type="button"
            onClick={checkIn}
            disabled={checkingIn || todayReward?.isCheckIn}
            className="btn-demo w-full max-w-md mx-auto block py-3 rounded-full font-bold disabled:opacity-50"
          >
            {checkingIn
              ? t('rewards.checkingIn')
              : todayReward?.isCheckIn
                ? t('rewards.checkedInBtn')
                : t('rewards.checkInNow')}
          </button>
        </section>

        <section>
          <h2 className="text-lg font-bold mb-4 text-white">{t('rewards.watchAds')}</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {ads.map((ad) => (
              <div
                key={ad._id}
                className="rounded-2xl border border-white/10 bg-black/40 p-5 flex items-center justify-between gap-4"
              >
                <div className="flex items-center gap-3">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src="/assets/images/coin.svg" alt="" className="w-10 h-10" />
                  <div>
                    <p className="font-semibold text-white">{ad.adLabel || t('rewards.watchAd')}</p>
                    <p className="text-demo-pink text-xl font-bold">+{ad.coinEarnedFromAd}</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => watchAd(ad)}
                  disabled={watchingId === ad._id}
                  className="btn-demo px-5 py-2.5 rounded-full text-sm font-semibold disabled:opacity-50 shrink-0"
                >
                  {watchingId === ad._id ? t('rewards.watching') : t('rewards.watchAd')}
                </button>
              </div>
            ))}
          </div>
          {!loading && ads.length === 0 && (
            <p className="text-white/50 text-center py-8">{t('rewards.noAdTasks')}</p>
          )}
        </section>

        <p className="text-center text-white/40 text-xs mt-10">
          <Link href="/shopping" className="text-demo-pink hover:underline">
            {t('rewards.topUpLink')}
          </Link>
        </p>
      </div>
    </div>
  );
}
