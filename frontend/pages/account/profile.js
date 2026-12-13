import React, { useEffect, useState } from 'react';
import { useApp } from '../../lib/store';
import { useUI } from '../../lib/ui';
import { fetchProfile, resendVerificationEmail } from '../../lib/api';
import AccountLayout from '../../components/AccountLayout';
import StatCard from '../../components/StatCard';

// 复刻原版模块 7180
function FeatureCard({ title, desc, action }) {
  return (
    <button
      type="button"
      className="text-left rounded-2xl bg-white/5 border border-white/10 p-6 hover:border-[#ff3f60]/30 transition"
    >
      <h3 className="text-lg font-semibold text-white">{title}</h3>
      <p className="text-sm text-gray-400 mt-2">{desc}</p>
    </button>
  );
}

function CrownIcon({ className = 'profile-stat__crown' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294z" />
      <path d="M5 21h14" />
    </svg>
  );
}

function UserIcon({ className = 'profile-quick__ico' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
      <path
        d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="7" r="4" />
    </svg>
  );
}

function GiftIcon({ className = 'profile-quick__ico' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
      <rect x="3" y="8" width="18" height="4" rx="1" />
      <path d="M12 8v13" />
      <path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7" />
      <path d="M7.5 8a2.5 2.5 0 0 1 0-5A4.8 8 0 0 1 12 8a4.8 8 0 0 1 4.5-5 2.5 2.5 0 0 1 0 5" />
    </svg>
  );
}

function BookmarkIcon({ className = 'profile-quick__ico' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
      <path
        d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function GearIcon({ className = 'profile-quick__ico' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
      <path
        d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function ChevronRightIcon({ className = 'invitecard__chevron' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="m9 18 6-6-6-6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export default function ProfilePage() {
  const { t, user, setUser, isAuth, isAnonymous, logout, showToast } = useApp();
  const { openLogin } = useUI();
  const [verifyBusy, setVerifyBusy] = useState(false);

  const isGuest = !isAuth || isAnonymous || user?.isAnonymouse;
  // L42：新注册账号默认未验证；仅向本人展示，且按服务端 delivered 如实提示
  const showVerifyBanner = !isGuest && user?.emailVerified === false;
  const displayName = isGuest ? t('profile.guest') : user?.name || user?.email || t('profile.user');
  const displayId = user?.uniqueId || (user?.uid ? String(user.uid).slice(0, 8) : '') || '—';
  const avatar = user?.profilePic || user?.profileImage || '';
  const coin = user?.coin ?? 0;
  const vipOn = !!user?.isVip;

  useEffect(() => {
    if (user?._id && isAuth) {
      fetchProfile(user._id).then((res) => {
        if (res && res.status && res.data) setUser(res.data);
      });
    }
  }, [user?._id, isAuth]);

  // L42：请求验证邮件。服务端未配置真实通道时 delivered=false，
  // 这里如实提示“未能发送”，绝不展示虚假成功。
  const resendVerification = async () => {
    if (verifyBusy) return;
    setVerifyBusy(true);
    try {
      const res = await resendVerificationEmail();
      const delivered = !!(res && res.data && res.data.delivered);
      if (delivered) {
        showToast(t('profile.verifyEmailSent'), 'success');
      } else {
        showToast(t('profile.verifyEmailNotDelivered'), 'error');
      }
    } catch (e) {
      showToast(t('profile.verifyEmailNotDelivered'), 'error');
    } finally {
      setVerifyBusy(false);
    }
  };

  const pushLogin = (path) => openLogin(path);
  const go = (path) => {
    if (isGuest) pushLogin(path);
    else window.location.assign(path);
  };

  const copyInvite = async () => {
    if (isGuest) {
      pushLogin('/account/profile');
      return;
    }
    const code = user?.inviteCode || user?.uniqueId || '';
    const link = `${typeof window !== 'undefined' ? window.location.origin : ''}/?ref=${code}`;
    try {
      await navigator.clipboard.writeText(link);
      showToast(t('share.applied'), 'success');
    } catch (e) {
      showToast(t('share.failed'), 'error');
    }
  };

  const features = [
    { title: t('profile.earnRewards'), desc: t('profile.dailyDesc'), action: () => (window.location.href = '/rewards') },
    { title: t('dashboard.myList'), desc: t('profile.watchlistHistory'), action: () => (window.location.href = '/my-list') },
    { title: t('share.title'), desc: t('dashboard.inviteBonus'), action: () => go('/share') },
    { title: t('navigation.download'), desc: t('profile.mobileDesc'), action: () => (window.location.href = '/mobile') },
  ];

  const quickItems = [
    {
      key: 'auth',
      icon: <UserIcon />,
      // [推测] 原版未登录态首格为「登录」；登录后按常见模式改为「退出登录」
      label: isGuest ? t('profile.signIn') : t('profile.signOut'),
      action: () => (isGuest ? pushLogin('/account/profile') : logout()),
    },
    {
      key: 'rewards',
      icon: <GiftIcon />,
      label: t('profile.earnRewards'),
      action: () => go('/rewards'),
    },
    {
      key: 'list',
      icon: <BookmarkIcon />,
      label: t('dashboard.myList'),
      action: () => (window.location.href = '/my-list'),
    },
    {
      key: 'settings',
      icon: <GearIcon />,
      label: t('account.settings'),
      action: () => go('/account/settings'),
    },
  ];

  return (
    <AccountLayout active="library">
      {/* 桌面端 */}
      <div className="hidden lg:block w-full max-w-[1100px] mx-auto px-2 lg:px-6 pb-8">
        <div className="flex items-center justify-between bg-white/5 border border-white/10 rounded-2xl p-6 mb-6">
          <div className="flex items-center gap-5">
            <div className="w-20 h-20 rounded-full bg-black/40 border border-white/10 overflow-hidden flex items-center justify-center shrink-0">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/assets/images/profileImage.png" alt="" width="80" height="80" className="object-cover w-full h-full" />
            </div>
            <div>
              <h2 className="text-2xl font-semibold text-white">{displayName}</h2>
              <p className="text-sm text-gray-400 mt-2">
                {t('profile.id')}: {displayId}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            {isGuest && (
              <button
                type="button"
                onClick={() => pushLogin('/account/profile')}
                className="px-5 py-3 rounded-xl bg-white/10 text-white font-medium border border-white/15 hover:bg-white/15 transition"
              >
                {t('profile.signIn')}
              </button>
            )}
            <button
              type="button"
              onClick={() => (window.location.href = '/shopping')}
              className="px-6 py-3 rounded-xl bg-gradient-to-r from-[#ff5a78] to-[#ff3f60] text-white font-semibold shadow-lg"
            >
              {t('profile.refill')}
            </button>
          </div>
        </div>

        {isGuest && <p className="text-sm text-gray-400 mb-6 -mt-2">{t('auth.signInDesc')}</p>}

        {showVerifyBanner && (
          <div className="flex items-center justify-between gap-4 bg-amber-500/10 border border-amber-400/30 rounded-xl px-4 py-3 mb-6">
            <p className="text-sm text-amber-200">{t('profile.emailUnverified')}</p>
            <button
              type="button"
              onClick={resendVerification}
              disabled={verifyBusy}
              className="px-4 py-2 rounded-lg bg-amber-400/90 text-black text-sm font-medium hover:bg-amber-300 transition disabled:opacity-60 shrink-0"
            >
              {t('profile.resendVerification')}
            </button>
          </div>
        )}

        <div className="grid grid-cols-3 gap-6 mb-6">
          <StatCard title={t('profile.totalCoins')} value={user?.coin ?? 0} />
          <StatCard title={t('profile.rewardCoins')} value={user?.rewardCoin ?? 0} />
          <StatCard title={t('profile.purchasedCoins')} value={user?.purchasedCoin ?? 0} />
        </div>

        <div className="grid grid-cols-2 gap-6">
          {features.map((f) => (
            <FeatureCard key={f.title} title={f.title} desc={f.desc} action={f.action} />
          ))}
        </div>
      </div>

      {/* 移动端 */}
      <div className="lg:hidden w-full max-w-[520px] mx-auto pt-12 pb-2">
        <div className="flex items-center justify-between pt-4 pb-3">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-full overflow-hidden bg-white/10 border border-white/10">
              {avatar ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={avatar} alt="" width="48" height="48" className="object-cover" />
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img src="/assets/images/profileImage.png" alt="" width="48" height="48" className="object-cover" />
              )}
            </div>
            <div className="leading-tight">
              <div className="text-white font-semibold">{displayName}</div>
              <div className="text-xs text-gray-400">
                {t('profile.id')}: {displayId}
              </div>
            </div>
          </div>
          {isGuest && (
            <button
              type="button"
              onClick={() => pushLogin('/account/profile')}
              className="px-4 py-2 rounded-xl bg-white/10 text-white text-sm border border-white/10"
            >
              {t('profile.signIn')}
            </button>
          )}
        </div>

        {showVerifyBanner && (
          <div className="flex items-center justify-between gap-3 bg-amber-500/10 border border-amber-400/30 rounded-xl px-3 py-2.5 mb-4">
            <p className="text-xs text-amber-200 leading-snug">{t('profile.emailUnverified')}</p>
            <button
              type="button"
              onClick={resendVerification}
              disabled={verifyBusy}
              className="px-3 py-1.5 rounded-lg bg-amber-400/90 text-black text-xs font-medium hover:bg-amber-300 transition disabled:opacity-60 shrink-0"
            >
              {t('profile.resendVerification')}
            </button>
          </div>
        )}

        <div className="profile-stats">
          <div className="profile-stat">
            <span className="profile-stat__l">{t('navigation.coins')}</span>
            <span className="profile-stat__v is-gold">
              <i className="mb-coin mb-coin--lg" aria-hidden="true" />
              <span>{coin}</span>
            </span>
            <button
              type="button"
              className="profile-stat__btn profile-stat__btn--red"
              onClick={() => go('/shopping')}
            >
              {t('profile.topUp')}
            </button>
          </div>
          <div className="profile-stat">
            <span className="profile-stat__l">
              <CrownIcon />
              {t('navigation.vip')}
            </span>
            <span className={`profile-stat__v${vipOn ? '' : ' profile-stat__v--vip'}`}>
              {vipOn ? t('profile.vipActive') : t('profile.vipNotJoined')}
            </span>
            <button
              type="button"
              className="profile-stat__btn profile-stat__btn--gold"
              onClick={() => go('/account/vip')}
            >
              {t('profile.vipFrom')}
            </button>
          </div>
        </div>

        <nav className="profile-quick" aria-label={t('auth.profile')}>
          {quickItems.map((item) => (
            <button
              key={item.key}
              type="button"
              className="profile-quick__item"
              onClick={item.action}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </nav>

        <div
          className="invitecard"
          role="link"
          tabIndex={0}
          aria-label={t('share.viewInviteDetail')}
          onClick={() => go('/share')}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              go('/share');
            }
          }}
        >
          <div className="invitecard__row">
            <div className="invitecard__main">
              <p className="invitecard__t">
                <GiftIcon className="invitecard__ico" />
                {t('share.title')}
              </p>
              <p className="invitecard__s">{t('share.inviteCardDesc')}</p>
            </div>
            <button
              type="button"
              className="invitecard__copy"
              onClick={(e) => {
                e.stopPropagation();
                copyInvite();
              }}
            >
              {t('share.copyInviteLink')}
            </button>
            <span className="invitecard__go" aria-hidden="true">
              <ChevronRightIcon />
            </span>
          </div>
        </div>
      </div>
    </AccountLayout>
  );
}
