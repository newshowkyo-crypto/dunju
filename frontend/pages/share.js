import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useApp } from '../lib/store';
import { useUI } from '../lib/ui';
import { errorText } from '../lib/errorCopy';
import { getToken, applyReferral, fetchProfile } from '../lib/api';

function BackIcon({ className = 'w-5 h-5' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M15 18l-6-6 6-6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export default function Share() {
  const { user } = useApp();
  return <AccountShare key={user?._id} />;
}

function AccountShare() {
  const router = useRouter();
  const { t, user, isAuth, setUser, mounted, settings, settingsFailed, reloadSettings, isAnonymous } = useApp();
  const { openLogin } = useUI();
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('');
  const [copied, setCopied] = useState('');
  const pending = useRef(false);
  const [received, setReceived] = useState(0);
  const [applying, setApplying] = useState(false);

  const enabled = settings?.referralRewardSwitch === true && settings.referralRewardCoins > 0;
  const incoming = typeof router.query.ref === 'string' ? router.query.ref.trim().slice(0, 64) : '';
  useEffect(() => {
    setCode(incoming);
    setReceived(0);
    setMessage('');
  }, [incoming, user?._id]);

  if (!mounted) return null;
  if (!isAuth || isAnonymous || !enabled || settingsFailed) return (
    <section className="benefits-page benefits-guest">
      <h1>{t('share.title')}</h1>
      {settingsFailed ? <div role="alert" className="catalog-alert">
        {t('content.loadFailed')}<button onClick={reloadSettings}>{t('common.retry')}</button>
      </div> : !settings ? <p role="status">{t('common.loading')}</p> : enabled ? <>
        <p>{t('share.signInHint')}</p>
        <button className="benefit-primary" onClick={() => openLogin(router.asPath)}>{t('myList.signIn')}</button>
      </> : <p>{t('common.errorReferralDisabled')}</p>}
      <Link href="/rewards">{t('rewards.title')}</Link>
    </section>
  );

  const prefix = router.locale === router.defaultLocale ? '' : '/' + router.locale;
  const inviteLink = user.referralCode
    ? window.location.origin + prefix + '/share?ref=' + encodeURIComponent(user.referralCode) : '';

  const flash = (kind) => {
    setCopied(kind);
    setTimeout(() => setCopied(''), 2000);
  };

  const copy = async (text, kind) => {
    try {
      await navigator.clipboard.writeText(text);
      flash(kind);
    } catch (e) {
      setMessage(t('common.copyFailed'));
    }
  };

  const shareNow = async () => {
    if (navigator.share) {
      try {
        await navigator.share({ title: t('share.title'), text: t('share.subtitle'), url: inviteLink });
        return;
      } catch (e) {
        if (e?.name === 'AbortError') return;
      }
    }
    await copy(inviteLink, 'link');
  };

  const apply = async () => {
    if (pending.current || !code.trim() || user.hasAppliedReferral) return;
    if (code.trim() === user.referralCode) return setMessage(t('common.errorOwnReferralCode'));
    const token = getToken();
    pending.current = true;
    setApplying(true);
    setMessage('');
    try {
      const res = await applyReferral(user._id, code.trim());
      if (token !== getToken()) return;
      if (!res?.status) return setMessage(errorText(res, t));
      const { reward, coins } = res.data;
      setReceived(reward);
      setCode('');
      setUser((prev) => prev?._id === user._id ? { ...prev, hasAppliedReferral: true, coin: coins, coins } : prev);
      const profile = await fetchProfile(user._id).catch(() => null);
      if (token === getToken() && profile?.status && profile.data?._id === user._id) setUser(profile.data);
    } catch (e) {
      if (token === getToken()) setMessage(t('share.failed'));
    } finally {
      pending.current = false;
      setApplying(false);
    }
  };

  return (
    <div className="benefits-page">
      <div className="invite-page">
        <button type="button" onClick={() => router.push('/rewards')} className="invite-back">
          <BackIcon />{t('rewards.title')}
        </button>
        <h1>{t('share.title')}</h1>
        <p>{t('share.reward', { count: settings.referralRewardCoins })}</p>
        {inviteLink && !incoming && (
          <section className="checkin-board">
            <h2>{t('share.yourCode')}</h2>
            <strong dir="ltr">{user.referralCode}</strong>
            <button type="button" className="benefit-primary" onClick={shareNow}>
              {copied === 'link' ? t('common.copied') : t('share.referNow')}
            </button>
            <div className="invite-actions">
              <button onClick={() => copy(user.referralCode, 'code')}>
                {copied === 'code' ? t('common.copied') : t('share.copyCode')}
              </button>
              <button onClick={() => copy(inviteLink, 'link')}>
                {copied === 'link' ? t('common.copied') : t('share.copyInviteLink')}
              </button>
            </div>
            <p dir="ltr" className="invite-url">{inviteLink}</p>
          </section>
        )}
        {received > 0 ? (
          <section className="checkin-board" role="status">
            <strong>{t('rewards.coinsEarned', { coins: received })}</strong>
            <p>{t('share.applied')}</p>
            <Link className="benefit-primary" href="/account/wallet">{t('profile.myWallet')}</Link>
          </section>
        ) : user.hasAppliedReferral ? <p>{t('common.errorReferralAlreadyApplied')}</p> : (
          <form onSubmit={(e) => { e.preventDefault(); apply(); }}>
            <label htmlFor="invite-code">{t('share.enterCode')}</label>
            <input id="invite-code" value={code} onChange={(e) => { setCode(e.target.value); setMessage(''); }}
              maxLength={64} placeholder={t('share.referralPlaceholder')} dir="ltr" />
            <button type="submit" className="benefit-primary" disabled={applying || !code.trim()}>
              {applying ? t('common.applying') : t('share.applyCode')}
            </button>
          </form>
        )}
        {message && <p role="status" className="reward-message">{message}</p>}
        {incoming && <button className="invite-back" onClick={() => router.replace('/share')}>{t('share.yourCode')}</button>}
      </div>
    </div>
  );
}
