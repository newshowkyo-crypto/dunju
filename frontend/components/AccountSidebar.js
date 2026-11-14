import React from 'react';
import { useRouter } from 'next/router';
import { useApp } from '../lib/store';
import {
  GearIcon,
  WalletIcon,
  RewardStarIcon,
  ListIcon,
  UserMinusIcon,
  LogoutIcon,
} from './Icons';

function Group({ label, children }) {
  return (
    <div>
      <div className="text-xs uppercase tracking-wide text-gray-500 mb-2 px-2">{label}</div>
      <div className="space-y-1">{children}</div>
    </div>
  );
}

export default function AccountSidebar({ active = 'profile' }) {
  const { t, logout } = useApp();
  const router = useRouter();

  const btnClass = (key) =>
    `w-full px-4 py-2.5 rounded-xl text-left border transition ${
      active === key
        ? 'bg-[#ff3f60]/15 border-[#ff3f60]/30 text-white'
        : 'bg-transparent border-white/10 text-gray-300 hover:bg-white/5'
    }`;

  const Item = ({ keyName, labelKey, icon: Icon, href }) => (
    <button type="button" onClick={() => router.push(href)} className={btnClass(keyName)}>
      <div className="flex items-center gap-3">
        <Icon />
        <span className="font-medium text-sm">{t(labelKey)}</span>
      </div>
    </button>
  );

  return (
    <aside className="hidden lg:block lg:w-[350px] shrink-0">
      <div className="sticky top-6 rounded-2xl border border-white/10 bg-black/30 p-4">
        <div className="space-y-6">
          <Group label={t('account.dashboard')}>
            <Item keyName="profile" labelKey="auth.profile" icon={GearIcon} href="/account/profile" />
            <Item keyName="wallet" labelKey="profile.myWallet" icon={WalletIcon} href="/account/wallet" />
            <Item
              keyName="rewards"
              labelKey="navigation.rewards"
              icon={RewardStarIcon}
              href="/rewards"
            />
          </Group>
          <Group label={t('dashboard.library')}>
            <Item keyName="myList" labelKey="profile.myList" icon={ListIcon} href="/my-list" />
          </Group>
          <Group label={t('profile.userSection')}>
            <Item
              keyName="delete"
              labelKey="profile.deleteAccount"
              icon={UserMinusIcon}
              href="/account/settings"
            />
            <button
              type="button"
              onClick={logout}
              className="w-full px-4 py-2.5 rounded-xl text-left border transition bg-gradient-to-r from-[#ff5a78] to-[#ff3f60] text-white border-transparent"
            >
              <div className="flex items-center gap-3">
                <LogoutIcon />
                <span className="font-medium text-sm">{t('nav.signOut')}</span>
              </div>
            </button>
          </Group>
        </div>
      </div>
    </aside>
  );
}
