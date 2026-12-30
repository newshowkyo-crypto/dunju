import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useApp } from '../lib/store';
import { useUI } from '../lib/ui';
import { getToken, adWatchReward, dailyCheckIn, fetchAdReward, fetchDailyReward, fetchProfile } from '../lib/api';
// L19：真实广告路径 + 同意门；无模拟倒计时、无默认预加载
import { showAd, hasAdConsent, setAdConsent } from '../lib/ad';

// 广告播放遮罩（L19：仅真实平台播放期间展示，不再本地倒计时假装完成）
function AdModal({ open }) {
  const { t } = useApp();
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[80] bg-black/90 flex flex-col items-center justify-center px-6">
      <div className="w-full max-w-sm rounded-2xl border border-white/10 bg-[#1a1a1a] p-8 text-center">
        <p className="text-lg font-bold mb-2">{t('rewards.watchAd')}</p>
        <p className="text-white/50 text-sm mb-6">{t('rewards.watching')}</p>
        <div className="w-16 h-16 mx-auto rounded-full border-4 border-demo-pink border-t-transparent animate-spin mb-4" />
      </div>
    </div>
  );
}

export default function Rewards() {
  const { user } = useApp();
  // 签到和广告的提交状态归当前账号所有，切换后不等待上一账号的请求。
  return <AccountRewards key={user?._id} />;
}

function AccountRewards() {
  const { t, user, isAuth, isAnonymous, setUser, showToast, mounted, settings } = useApp();
  const { openLogin } = useUI();
  // L19：前台状态与服务端开关同步（关闭时无任何广告请求/发奖入口）
  const adRewardEnabled = settings?.ads?.rewardEnabled === true;
  const [schedule, setSchedule] = useState(null);
  const [failed, setFailed] = useState(false);
  const [adFailed, setAdFailed] = useState(false);
  const requestId = useRef(0);
  const saving = useRef(false);
  const account = isAuth && !isAnonymous ? user?._id : null;
  const [ads, setAds] = useState([]);
  const [adCount, setAdCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [checkingIn, setCheckingIn] = useState(false);
  const [adOpen, setAdOpen] = useState(false);
  const [watchingId, setWatchingId] = useState(null);
  const [consentNeeded, setConsentNeeded] = useState(false);
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    if (!account) return;
    const seq = ++requestId.current;
    setLoading(true);
    setFailed(false);
    setAdFailed(false);
    const [daily, ad] = await Promise.allSettled([
      fetchDailyReward(), adRewardEnabled ? fetchAdReward() : null,
    ]);
    if (seq !== requestId.current) return;
    if (daily.value?.status) setSchedule({ ...daily.value, account });
    else {
      setFailed(true);
      setSchedule(null);
    }
    setAdFailed(adRewardEnabled && !ad.value?.status);
    setAds(ad.value?.data || []);
    setAdCount(ad.value?.userWatchAds?.count || 0);
    setLoading(false);
  }, [account, adRewardEnabled]);

  useEffect(() => {
    if (!mounted || !account) return;
    load();
    const refresh = () => { if (!document.hidden && !saving.current) load(); };
    document.addEventListener('visibilitychange', refresh);
    return () => {
      requestId.current += 1;
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [mounted, load, account]);

  if (!mounted) return null;
  if (!account) return (
    <section className="benefits-page benefits-guest">
      <h1>{t('rewards.title')}</h1>
      <p>{t('rewards.signInHint')}</p>
      <button className="benefit-primary" onClick={() => openLogin('/rewards')}>{t('myList.signIn')}</button>
      <Link href="/genres">{t('myList.browse')}</Link>
    </section>
  );

  const current = schedule?.account === account ? schedule : null;
  const todayReward = current?.data.find((row) => row.day === current.day);
  const applyBalance = (coins) => {
    if (coins == null) return;
    setUser((prev) => prev?._id === account ? { ...prev, coin: coins, coins } : prev);
  };
  const updateBalance = async (token) => {
    const profile = await fetchProfile(account).catch(() => null);
    if (profile?.status && profile.data?._id === account && token === getToken()) setUser(profile.data);
  };

  const checkIn = async () => {
    if (!todayReward || current.claimed || saving.current) return;
    const token = getToken();
    saving.current = true;
    setCheckingIn(true);
    setMessage('');
    try {
      const res = await dailyCheckIn();
      if (token !== getToken()) return;
      if (res?.status) {
        setSchedule((prev) => prev && { ...prev, claimed: true, streak: res.data.streak });
        setMessage(t('rewards.coinsEarned', { coins: res.data.reward }));
        applyBalance(res.data.coins);
      } else {
        setMessage(t(res?.message === 'Already checked in today' ? 'rewards.checkedInBtn' : 'rewards.checkInFailed'));
      }
    } catch {
      if (token === getToken()) setMessage(t('rewards.verify'));
    } finally {
      if (token === getToken()) await Promise.all([load(), updateBalance(token)]);
      setCheckingIn(false);
      saving.current = false;
    }
  };

  const watchAd = async (ad) => {
    // L19：服务端开关关闭时前端直接拒绝（不发请求、不进入播放态）
    if (!adRewardEnabled) {
      setMessage(t('rewards.adsDisabled'));
      return;
    }
    // L19：未同意前不加载任何第三方广告资源
    if (!hasAdConsent()) {
      setConsentNeeded(true);
      setMessage(t('rewards.consentRequired'));
      return;
    }
    if (saving.current) return;
    saving.current = true;
    const token = getToken();
    setWatchingId(ad._id);
    setMessage('');
    setAdOpen(true);
    try {
      // L19：仅真实平台 rewarded 广告；无填充/加载失败即异常，绝不本地模拟
      await showAd();
      if (getToken() !== token) return;
      // L15：只提交服务端认可的 adLabel，奖励金额由后端按配置发放。
      const res = await adWatchReward(user._id, undefined, ad.adLabel);
      if (token !== getToken()) return;
      if (res?.status) {
        applyBalance(res.data?.coins);
        const text = t('rewards.coinsEarned', { coins: res.data?.earned ?? ad.coinEarnedFromAd });
        setMessage(text);
        showToast(text, 'success');
        await updateBalance(token);
        if (token === getToken()) await load();
      } else {
        const msg = res?.message || '';
        setMessage(
          msg.toLowerCase().includes('limit') ? t('rewards.adLimitReached') : msg || t('rewards.adRewardFailed')
        );
      }
    } catch (e) {
      if (token !== getToken()) return;
      const msg = e?.message || '';
      if (msg === 'ad_consent_missing') {
        setConsentNeeded(true);
        setMessage(t('rewards.consentRequired'));
      } else if (msg === 'ad_closed') setMessage(t('rewards.adClosed'));
      else if (['no_ad_unit', 'gpt_load_failed', 'slot_define_failed', 'ad_empty', 'ad_show_failed'].includes(msg))
        setMessage(t('rewards.adLoadFailed'));
      else setMessage(e?.response?.data?.message || t('rewards.adRewardFailed'));
    } finally {
      saving.current = false;
      setAdOpen(false);
      setWatchingId(null);
    }
  };

  // L19：用户明确同意后才允许后续加载广告脚本/发起请求
  const allowAds = () => {
    setAdConsent(true);
    setConsentNeeded(false);
    setMessage('');
  };

  return (
    <div className="benefits-page">
      <AdModal open={adOpen} />
      <div className="benefits-content">
        <header>
          <h1>{t('rewards.title')}</h1>
          <Link href="/account/wallet">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/assets/images/coinFrame.svg" alt="" width="24" height="24" />
            {user.coin ?? user.coins ?? 0} <span>{t('profile.myWallet')} ›</span>
          </Link>
        </header>
        <section className="checkin-board" aria-busy={loading}>
          <div className="checkin-heading">
            <div>
              <h2>{t('rewards.dailyCheckIn')}</h2>
              {current && <p>{t('rewards.days', { count: current.streak })}</p>}
            </div>
            {current && <small dir="ltr">{current.today} · {current.timezone}</small>}
          </div>
          {failed ? <div role="alert" className="catalog-alert">
            {t('content.loadFailed')}<button onClick={load}>{t('common.retry')}</button>
          </div> : !current ? <div className="checkin-pending" role="status">
            <p>{t('common.loading')}</p>
            <div className="checkin-days" aria-hidden="true">
              {Array.from({ length: 7 }, (_, index) => <span key={index} />)}
            </div>
          </div> : <>
            {current.data.length > 0 && <ol className="checkin-days">
              {Array.from({ length: 7 }, (_, i) => {
                const day = i + 1;
                const row = current.data.find((item) => item.day === day);
                const today = day === current.day;
                return <li key={day} aria-current={today ? 'date' : undefined} className={row?.isCheckIn ? 'earned' : ''}>
                  <span>{today ? t('profile.today') : t('rewards.day', { day })}</span>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {row ? <img src="/assets/images/coinFrame.svg" alt="" width="26" height="26" /> : <span aria-hidden="true">&nbsp;</span>}
                  <strong>{row ? '+' + row.reward : '—'}</strong>
                  {row?.isCheckIn && <b aria-label={t('rewards.claimed')}>✓</b>}
                </li>;
              })}
            </ol>}
            {todayReward ? <button type="button" className="benefit-primary" onClick={checkIn}
              disabled={loading || checkingIn || current.claimed || !!watchingId}>
              {checkingIn ? t('rewards.checkingIn') : current.claimed ? t('rewards.checkedInBtn')
                : t('rewards.claim', { count: todayReward.reward })}
            </button> : <p className="benefit-muted">{t('rewards.unavailable')}</p>}
          </>}
          {message && <p className="reward-message" role="status">{message}</p>}
        </section>
        {settings?.referralRewardSwitch && settings.referralRewardCoins > 0 &&
          <Link className="invite-entry" href="/share">
            <span><strong>{t('share.title')}</strong>{t('share.reward', { count: settings.referralRewardCoins })}</span>
            <span aria-hidden="true">›</span>
          </Link>}
        {adRewardEnabled && <section className="reward-ads">
          <h2>{t('rewards.watchAds')}</h2>
          {adFailed ? <div role="alert" className="catalog-alert">
            {t('content.loadFailed')}<button onClick={load}>{t('common.retry')}</button>
          </div> : <>
              <p>{t('rewards.adsToday')} · {adCount}</p>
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
                      disabled={!!watchingId || checkingIn}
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
              {consentNeeded && (
                <div className="mt-4 text-center">
                  <button
                    type="button"
                    onClick={allowAds}
                    className="btn-demo px-5 py-2.5 rounded-full text-sm font-semibold"
                  >
                    {t('rewards.allowAds')}
                  </button>
                </div>
              )}
            </>
          }
        </section>}

        <p className="benefit-topup">
          <Link href="/shopping">
            {t('profile.topUp')}
          </Link>
        </p>
      </div>
    </div>
  );
}
