import React from 'react';
import { useRouter } from 'next/router';
import { useApp } from '../lib/store';
import { useUI } from '../lib/ui';
import { ChevronLeftIcon, GearIcon, WalletIcon, RewardStarIcon, ListIcon, UserMinusIcon, LogoutIcon } from './Icons';

// 复刻原版模块 9321 的 Section / SideButton
function Section({ title, children }) {
  if (!title.trim()) return <div className="space-y-1">{children}</div>;
  return (
    <div>
      <div className="text-xs uppercase tracking-wide text-gray-500 mb-2 px-2">{title}</div>
      <div className="space-y-1">{children}</div>
    </div>
  );
}

function SideButton({ icon: Icon, label, active = false, highlight = false, onClick }) {
  const cls = highlight
    ? 'bg-gradient-to-r from-[#ff5a78] to-[#ff3f60] text-white border-transparent'
    : active
      ? 'bg-[#ff3f60]/15 border-[#ff3f60]/30 text-white'
      : 'bg-transparent border-white/10 text-gray-300 hover:bg-white/5';
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      className={`w-full px-4 py-2.5 rounded-xl text-left border transition ${cls}`}
    >
      <div className="flex items-center gap-3">
        {Icon && <Icon className="w-5 h-5 shrink-0" />}
        <span className="font-medium text-sm">{label}</span>
      </div>
    </button>
  );
}

// 复刻原版模块 9321 的侧边导航 j
function SidebarNav({ active }) {
  const { t, isAuth, logout } = useApp();
  const router = useRouter();
  const { openLogin, openLogout } = useUI();
  const pushLogin = (path) => openLogin(path);

  return (
    <div className="space-y-6">
      <Section title={t('profile.accountSection')}>
        <SideButton
          label={t('auth.profile')}
          active={active === 'profile'}
          onClick={() => router.push('/account/profile')}
          icon={GearIcon}
        />
        <SideButton
          label={t('dashboard.wallet')}
          active={active === 'wallet'}
          onClick={() => (isAuth ? router.push('/account/wallet') : pushLogin('/account/wallet'))}
          icon={WalletIcon}
        />
        <SideButton
          label={t('profile.rewards')}
          active={active === 'rewards'}
          onClick={() => (isAuth ? router.push('/rewards') : pushLogin('/rewards'))}
          icon={RewardStarIcon}
        />
      </Section>

      <Section title={t('dashboard.library')}>
        <SideButton
          label={t('dashboard.myList')}
          active={active === 'library'}
          onClick={() => router.push('/my-list')}
          icon={ListIcon}
        />
      </Section>

      <Section title={t('profile.userSection')}>
        {isAuth ? (
          <>
            <SideButton
              label={t('profile.deleteAccount')}
              active={active === 'delete'}
              onClick={() => router.push('/account/delete')}
              icon={UserMinusIcon}
            />
            <SideButton label={t('profile.signOut')} highlight onClick={openLogout} icon={LogoutIcon} />
          </>
        ) : (
          <SideButton label={t('profile.signIn')} highlight onClick={() => pushLogin('/my-list')} />
        )}
      </Section>
    </div>
  );
}

// 复刻原版模块 9321 的账户布局 v
export default function AccountLayout({
  children,
  active = 'library',
  title = '',
  showSidebarOnMobile = false,
}) {
  const { t } = useApp();
  const router = useRouter();
  const isMyList = router.pathname === '/my-list';
  const showBack = router.pathname.startsWith('/account') && router.pathname !== '/account/profile';

  return (
    <div className="bg-[#070707] text-white lg:min-h-screen">
      <div className="pointer-events-none fixed inset-0 opacity-60 z-10">
        <div className="absolute -top-40 -left-40 w-96 h-96 rounded-full bg-[#ff3f60]/15 blur-3xl" />
        <div className="absolute top-20 right-[-120px] w-96 h-96 rounded-full bg-[#e8c57a]/10 blur-3xl" />
      </div>

      <div className="relative z-10 w-full max-w-[1400px] mx-auto pt-2 lg:pt-32">
        <div className="lg:flex lg:gap-8 mx-4">
          <aside className="hidden lg:block lg:w-[350px] shrink-0">
            <div className="sticky top-6 rounded-2xl border border-white/10 bg-black/30 p-4">
              <SidebarNav active={active} />
            </div>
          </aside>

          {!!title && !showSidebarOnMobile && !isMyList && (
            <div className="lg:hidden px-4 pt-12 pb-2 flex items-center gap-3 z-50 w-full">
              {showBack && (
                <button
                  type="button"
                  onClick={() => router.push('/account/profile')}
                  aria-label={t('common.back')}
                  className="w-10 h-10 rounded-xl bg-white/5 border border-white/10 flex items-center justify-center shrink-0"
                >
                  <ChevronLeftIcon />
                </button>
              )}
              <div>
                <div className="text-white font-semibold">{title}</div>
                <div className="text-xs text-gray-400">{t('profile.accountSection')}</div>
              </div>
            </div>
          )}

          <div className="w-full lg:flex-1 min-w-0">{children}</div>
        </div>
      </div>
    </div>
  );
}
