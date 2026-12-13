import { useEffect, useState } from 'react';
import Link from 'next/link';
import AccountLayout from '../components/AccountLayout';
import { useApp } from '../lib/store';
import { useUI } from '../lib/ui';
import { fetchAdReward, fetchDailyReward } from '../lib/api';

function Activity() {
  const { t, user, settings, locale } = useApp();
  const [data, setData] = useState(null);
  const [revision, setRevision] = useState(0);
  const showAds = settings?.ads?.rewardEnabled === true;
  useEffect(() => {
    let stale = false;
    setData(null);
    Promise.all([fetchDailyReward(), showAds ? fetchAdReward() : null])
      .then(([daily, ad]) => {
        if (stale) return;
        if (!daily.status || (showAds && !ad?.status)) throw Error();
        setData({ streak: daily.streak ?? 0, watched: ad?.userWatchAds?.count || 0 });
      })
      .catch(() => { if (!stale) setData(false); });
    return () => { stale = true; };
  }, [showAds, revision]);

  const links = [
    ['/account/wallet', t('account.coins'), user.coins ?? user.coin ?? 0],
    ['/rewards', t('dashboard.checkInStreak'), data?.streak],
    ...(showAds ? [['/rewards', t('dashboard.adsWatched'), data?.watched]] : []),
  ];
  return <>
    <div className="viewer-stats">
      {links.map(([href, label, amount]) => <Link key={label} href={href}>
        <span>{label}</span><strong>{amount == null ? '—' : amount.toLocaleString(locale)}</strong>
      </Link>)}
    </div>
    {data === false && <button className="viewer-secondary" onClick={() => setRevision(revision + 1)}>{t('common.retry')}</button>}
    {data === null && <p role="status">{t('common.loading')}</p>}
    <div className="viewer-row">
      <Link href="/my-list">{t('dashboard.myList')}</Link>
      <Link href="/my-list?tab=history">{t('dashboard.history')}</Link>
      {settings?.referralRewardSwitch && settings.referralRewardCoins > 0 && <Link href="/share">{t('share.title')}</Link>}
    </div>
  </>;
}

export default function Dashboard() {
  const { t, user, mounted } = useApp();
  const { openLogin } = useUI();
  return <AccountLayout active="dashboard" title={t('dashboard.subtitle')}>
    {mounted && (user ? <Activity key={user._id} /> :
      <button type="button" className="viewer-primary" onClick={() => openLogin('/dashboard')}>{t('nav.signIn')}</button>)}
  </AccountLayout>;
}
