import React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useApp } from '../lib/store';

// 复刻原版模块 F（底部移动导航）
// 顺序/图标/文案与线上原版一致：首页 / 推荐 / 奖励 / 新片热播 / 我的
// 原版按当前路由切换“实心/空心”两套图标（home.png/homeFill.png 等），
// 实测：/ → homeFill、/for-you → reelFilled、/new → listFilled、
// /account* → profileFill，其余路由全部为空心图标；奖励没有实心变体。
const ITEMS = [
  {
    href: '/',
    labelKey: 'nav.home',
    icon: '/assets/images/home.png',
    activeIcon: '/assets/images/homeFill.png',
    match: (p) => p === '/',
  },
  {
    href: '/for-you',
    labelKey: 'nav.forYou',
    icon: '/assets/images/reel.png',
    activeIcon: '/assets/images/reelFilled.png',
    match: (p) => p === '/for-you',
  },
  {
    href: '/rewards',
    labelKey: 'nav.rewards',
    icon: '/assets/images/reward.svg',
    activeIcon: '/assets/images/reward.svg',
    match: (p) => p === '/rewards',
  },
  {
    href: '/new',
    labelKey: 'nav.newHot',
    icon: '/assets/images/list.png',
    activeIcon: '/assets/images/listFilled.png',
    match: (p) => p === '/new',
  },
  {
    href: '/account',
    labelKey: 'nav.account',
    icon: '/assets/images/profile.png',
    activeIcon: '/assets/images/profileFill.png',
    match: (p) => p.startsWith('/account'),
    profile: true,
  },
];

// 线上实测：/movie-genres/All-movies 的底部导航是另一套
// （首页 / 为你 / 奖励 / 我的列表 / 个人资料，五个入口全部为空心图标且不高亮）
const ALL_MOVIES_ITEMS = [
  { href: '/', labelKey: 'nav.home', icon: '/assets/images/home.png', match: () => false },
  { href: '/for-you', labelKey: 'nav.forYouAlt', icon: '/assets/images/reel.png', match: () => false },
  { href: '/rewards', labelKey: 'nav.rewards', icon: '/assets/images/reward.svg', match: () => false },
  { href: '/my-list', labelKey: 'nav.myListAlt', icon: '/assets/images/list.png', match: () => false },
  {
    href: '/account',
    labelKey: 'nav.profileAlt',
    icon: '/assets/images/profile.png',
    match: () => false,
    profile: true,
  },
];

export default function BottomNav() {
  const { t } = useApp();
  const router = useRouter();
  const isAllMovies =
    router.pathname === '/movie-genres/[slug]' && router.query.slug === 'All-movies';
  const items = isAllMovies ? ALL_MOVIES_ITEMS : ITEMS;

  return (
    <nav className="md:hidden fixed bottom-0 left-0 right-0 bg-black border-t border-gray-800 z-50 mobile-nav-safe">
      <div className="max-w-[1200px] mx-auto py-2">
        <div className="flex items-center justify-between">
          {items.map((it) => {
            const active = it.match(router.pathname);
            return (
              <Link
                key={it.href}
                href={it.href}
                aria-label={t(it.labelKey)}
                className="flex-1 flex flex-col items-center text-white text-xs"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={active ? it.activeIcon : it.icon}
                  alt=""
                  className={`w-6 h-6 mb-1 object-contain ${it.profile ? 'rounded-full' : ''}`}
                />
                <span>{t(it.labelKey)}</span>
              </Link>
            );
          })}
        </div>
      </div>
    </nav>
  );
}
