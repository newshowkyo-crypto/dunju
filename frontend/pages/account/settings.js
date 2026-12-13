import React from 'react';
import { useRouter } from 'next/router';
import AccountLayout from '../../components/AccountLayout';
import { useApp } from '../../lib/store';
import { useUI } from '../../lib/ui';
import { ChevronRightSmall } from '../../components/Icons';

// 复刻原版模块 6178（设置页）
export default function SettingsPage() {
  const { t, settings, isAuth, user, showToast } = useApp();
  const { openLogout } = useUI();
  const router = useRouter();

  const isGuest = !isAuth || !!user?.isAnonymouse;

  // 外链直接打开，站内路由用 push
  const open = (link, fallback) => {
    const target = link || fallback;
    if (!target) return;
    if (target.startsWith('http')) {
      if (typeof window !== 'undefined') window.open(target, '_blank', 'noopener,noreferrer');
      return;
    }
    router.push(target);
  };

  // L42：客服入口连接正式邮箱；未配置时如实提示，不给不可用链接
  const openSupport = () => {
    const email = String(settings?.contactEmail || '').trim();
    if (!email) {
      showToast(t('settings.supportNotConfigured'), 'error');
      return;
    }
    const subject = encodeURIComponent(t('settings.supportSubject'));
    if (typeof window !== 'undefined') {
      window.open(`mailto:${encodeURIComponent(email)}?subject=${subject}`, '_blank', 'noopener,noreferrer');
    }
  };

  const rows = [
    { label: t('navigation.download'), onClick: () => open('', '/mobile') },
    { label: t('settings.contactSupport'), onClick: openSupport },
    {
      label: t('settings.termsOfService'),
      onClick: () => open(settings?.termsOfUsePolicyLink, '/terms-of-service'),
    },
    {
      label: t('settings.privacyPolicy'),
      onClick: () => open(settings?.privacyPolicyLink, '/privacy-policy'),
    },
    { label: t('settings.deleteAccount'), onClick: () => open('', '/account/delete') },
  ];

  return (
    <AccountLayout active="settings" title={t('account.settings')}>
      <div className="w-full max-w-[520px] mx-auto px-4 pb-24">
        <div className="pt-4 hidden lg:block">
          <div className="text-white text-xl font-bold">{t('account.settings')}</div>
          <div className="text-gray-400 text-sm">{t('profile.managePref')}</div>
        </div>
        <div className="lg:hidden pt-2 pb-1">
          <div className="text-gray-400 text-sm">{t('profile.managePref')}</div>
        </div>

        <div className="mt-4 rounded-2xl overflow-hidden border border-white/10 bg-black/30">
          {rows.map((row) => (
            <button
              key={row.label}
              type="button"
              onClick={row.onClick}
              className="w-full flex items-center justify-between px-4 py-4 text-left hover:bg-white/5 border-b border-white/5 last:border-b-0 text-white"
            >
              <span className="text-sm">{row.label}</span>
              <span className="text-gray-500">
                <ChevronRightSmall />
              </span>
            </button>
          ))}
          {!isGuest && (
            <button
              type="button"
              onClick={openLogout}
              className="w-full flex items-center justify-between px-4 py-4 text-left hover:bg-white/5 border-b border-white/5 last:border-b-0 text-[#ff5a78] font-semibold"
            >
              <span className="text-sm">{t('nav.signOut')}</span>
              <span className="text-gray-500">
                <ChevronRightSmall />
              </span>
            </button>
          )}
        </div>
      </div>
    </AccountLayout>
  );
}
