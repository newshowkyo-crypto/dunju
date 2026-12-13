import Link from 'next/link';
import { useRouter } from 'next/router';
import { useApp } from '../lib/store';
import { useUI } from '../lib/ui';
import { GearIcon, WalletIcon, RewardStarIcon, ListIcon, LogoutIcon } from './Icons';

export function PersonIcon() {
  return <svg viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" strokeWidth="1.7"
    fill="none" strokeLinecap="round" aria-hidden="true">
    <circle cx="12" cy="7.5" r="4" /><path d="M4 21v-1a6 6 0 016-6h4a6 6 0 016 6v1" />
  </svg>;
}

export default function AccountSidebar({ active }) {
  const { t, user } = useApp();
  const { openLogin, openLogout } = useUI();
  const router = useRouter();
  const links = [
    ['profile', '/account/profile', 'auth.profile', PersonIcon],
    ['wallet', '/account/wallet', 'dashboard.wallet', WalletIcon],
    ['rewards', '/rewards', 'profile.rewards', RewardStarIcon],
    ['library', '/my-list', 'dashboard.myList', ListIcon],
    ['settings', '/account/settings', 'account.settings', GearIcon],
  ];
  return (
    <aside className="viewer-side">
      <nav aria-label={t('profile.myAccount')}>
        <strong>{t('profile.myAccount')}</strong>
        {links.map(([key, path, label, Icon]) =>
          <Link key={key} href={path} prefetch={false} aria-current={active === key ? 'page' : undefined}>
            <Icon />{t(label)}
          </Link>)}
        {user ? <button type="button" onClick={openLogout}><LogoutIcon />{t('nav.signOut')}</button>
          : <button type="button" onClick={() => openLogin(router.asPath)}><PersonIcon />{t('nav.signIn')}</button>}
      </nav>
    </aside>
  );
}
