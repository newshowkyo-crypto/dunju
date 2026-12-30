import UserBar from '../../components/UserBar';
import { downloadLinks } from '../../lib/download';
import { useState } from 'react';
import Link from 'next/link';
import AccountLayout from '../../components/AccountLayout';
import { useApp } from '../../lib/store';
import { useUI } from '../../lib/ui';
import { api, getToken, persistAuth, resendVerificationEmail } from '../../lib/api';
import { AuthField } from '../../components/AuthFields';
import { ChevronRightSmall, GearIcon, WalletIcon, RewardStarIcon, ListIcon, InviteIcon } from '../../components/Icons';

function Identity({ user }) {
  const { t, setUser } = useApp();
  const { openLogin } = useUI();
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const edit = (value) => { setError(''); setMessage(''); setDraft(value); };
  const save = async (e) => {
    e.preventDefault();
    if (busy) return;
    const account = getToken();
    const value = draft.trim();
    if (!value) return setError(t('common.errorNameRequired'));
    setError('');
    setBusy(true);
    try {
      const res = await api.patch('/api/client/user/profile/name', { name: value });
      if (getToken() !== account) return;
      if (!res?.status || res.data?._id !== user._id || res.data?.name !== value) throw Error();
      persistAuth(res.data);
      setUser(res.data);
      setDraft(null);
      setMessage(t('profile.updated'));
    } catch {
      setError(t('common.tryAgain'));
    } finally {
      setBusy(false);
    }
  };
  const verify = async () => {
    if (busy) return;
    setBusy(true);
    setMessage('');
    setError('');
    try {
      const res = await resendVerificationEmail();
      if (res?.status && res.data?.delivered) setMessage(t('profile.verifyEmailSent'));
      else setError(t('profile.verifyEmailNotDelivered'));
    } catch {
      setError(t('common.tryAgain'));
    } finally {
      setBusy(false);
    }
  };

  return <section className="viewer-id">
    <UserBar right={!user ? <button className="viewer-primary" onClick={() => openLogin('/account/profile')}>{t('nav.signIn')}</button>
        : draft === null && <button className="viewer-secondary" disabled={busy} onClick={() => edit(user.name || '')}>
          {t('profile.editName')}
        </button>} />
    {draft !== null && <form className="viewer-edit" onSubmit={save}>
      <AuthField label={t('profile.name')} name="nickname" autoFocus maxLength={60} autoComplete="nickname"
        value={draft} dir="auto" onChange={(e) => edit(e.target.value)} disabled={busy} />
      <div className="viewer-actions">
        <button type="button" className="viewer-secondary" disabled={busy} onClick={() => edit(null)}>{t('common.cancel')}</button>
        <button type="submit" className="viewer-primary" disabled={busy || draft.trim() === user.name}>
          {t(busy ? 'common.loading' : 'profile.save')}
        </button>
      </div>
    </form>}
    {user?.emailVerified === false && !user.operatorLogin && draft === null && <div className="viewer-verify">
      <span>{t('profile.emailUnverified')}</span>
      <button onClick={verify} disabled={busy}>{t('profile.resendVerification')}</button>
    </div>}
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
  </section>;
}

export default function ProfilePage() {
  const { t, user, settings, locale, mounted, sessionRevision } = useApp();
  const enabled = settings?.referralRewardSwitch && settings.referralRewardCoins > 0;
  const expiry = user?.isVip && user.planExpiry ? new Date(user.planExpiry) : null;
  if (!mounted) return <p className="viewer-loading" role="status">{t('common.loading')}</p>;
  const tools = [
    ['/my-list', t('dashboard.myList'), ListIcon],
    ['/rewards', t('dashboard.dailyRewards'), RewardStarIcon],
    ['/dashboard', t('dashboard.subtitle'), WalletIcon],
    ['/account/settings', t('account.settings'), GearIcon],
  ];

  return <AccountLayout active="profile">
    <div className="viewer-profile">
      <Identity user={user} key={`${user?._id || 'guest'}-${sessionRevision}`} />
      {user?.operatorLogin && <a className="viewer-invite" href={user.operatorLogin} target="_blank" rel="noopener noreferrer">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 2 3.5 5.5V11c0 5.5 4.5 9.2 8.5 11 4-1.8 8.5-5.5 8.5-11V5.5Z" />
          <path d="m8.5 12 2.3 2.3 4.7-5" />
        </svg>
        <div><strong>{t('profile.operatorLogin')}</strong><p>{t('profile.operatorHint')}</p></div>
        <ChevronRightSmall />
      </a>}
      <div className="viewer-balance">
        <section>
          <h2>{t('dashboard.wallet')}</h2>
          {user ? <strong><img src="/assets/images/coin.png" alt="" />{Number(user.coins ?? user.coin ?? 0).toLocaleString(locale)}</strong>
            : <strong>{t('account.purchaseCoins')}</strong>}
          <div>
            <Link href="/shopping" className="viewer-primary">{t('dashboard.topUp')}</Link>
            {user && <Link href="/account/wallet">{t('profile.viewDetails')}</Link>}
          </div>
        </section>
        <section>
          <h2>{t('account.vip')}</h2>
          <strong>{t(user?.isVip ? 'profile.vipActive' : 'profile.vipNotJoined')}</strong>
          {expiry && Number.isFinite(expiry.getTime()) && <small>{t('profile.validUntil')} {expiry.toLocaleDateString(locale)}</small>}
          <div><Link href="/account/vip" className="viewer-vip">
            {t(user?.isVip ? 'profile.vipManage' : 'profile.seePlans')}
          </Link></div>
        </section>
      </div>
      <nav className="viewer-links" aria-label={t('profile.myAccount')}>
        {tools.map(([href, label, Icon]) => <Link key={href} href={href} prefetch={false}>
          <Icon className="w-6 h-6" /><span>{label}</span>
        </Link>)}
      </nav>
      {enabled && <Link className="viewer-invite" href="/share">
        <InviteIcon className="w-6 h-6" />
        <div><strong>{t('share.title')}</strong><p>{t('dashboard.inviteBonus')}</p></div>
        <ChevronRightSmall />
      </Link>}
      <div className="viewer-row">
        <Link href="/messages">{t('messages.title')}</Link>
        {downloadLinks(settings).available && <Link href="/mobile">{t('navigation.download')}</Link>}
        <Link href="/my-list?tab=history">{t('dashboard.history')}</Link>
      </div>
    </div>
  </AccountLayout>;
}
