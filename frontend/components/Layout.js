import React from 'react';
import { useRouter } from 'next/router';
import Header from './Header';
import Footer from './Footer';
import BottomNav from './BottomNav';

// 复刻原版模块 V（站点外壳）：按路由决定是否渲染 Header/Footer/BottomNav 以及 main 的留白
// 已核对线上原版：/account/vip、/shopping、/for-you 不渲染站头与页脚；
// /search 经实测渲染站头 + 底部导航 + 页脚（页脚含 /fandom、/mobile、/cms 等链接），故不在此列
const ROUTE_RULES = [
  { match: '/for-you', hideHeader: true, hideFooter: true },
  { match: '/account/vip', hideHeader: true, hideFooter: true },
  { match: '/shopping', hideHeader: true, hideFooter: true },
  { match: '/episodes/', hideFooter: true, hideBottomNav: true },
  { match: '/watch', hideFooter: true, hideBottomNav: true },
  // 原版 /series/[id] 只有 header.mbar，无站头/页脚/底部导航
  { match: '/series/', hideHeader: true, hideFooter: true, hideBottomNav: true },
  // 线上实测（2026-11-14）：/messages 无站头与页脚，仅底部导航；main 为 flex-1 overflow-hidden
  { match: '/messages', hideHeader: true, hideFooter: true },
];

export default function Layout({ children }) {
  const router = useRouter();

  const rule = ROUTE_RULES.find((r) => router.pathname?.includes(r.match));
  const hideHeader = !!rule?.hideHeader;
  const hideFooter = !!rule?.hideFooter;
  const hideBottomNav = !!rule?.hideBottomNav;

  const isEpisode = router.pathname.startsWith('/episodes/') || router.pathname === '/watch';
  const isMessages = router.pathname === '/messages';
  const isHome = router.pathname === '/';
  const isForYou = router.pathname === '/for-you';
  const isBrowse =
    router.pathname === '/ranking' ||
    router.pathname === '/search' ||
    router.pathname === '/new' ||
    router.pathname === '/filter' ||
    router.pathname === '/genres' ||
    router.pathname.startsWith('/movie-genres');
  const isMyList = router.pathname === '/my-list';
  const isContent = router.pathname.startsWith('/content/') || ['/cms', '/terms-of-service', '/404'].includes(router.pathname);
  const isAccount =
    router.pathname === '/account' ||
    router.pathname === '/dashboard' ||
    router.pathname === '/account/profile' ||
    router.pathname === '/account/wallet' ||
    router.pathname === '/account/settings' ||
    router.pathname === '/account/delete' ||
    router.pathname === '/rewards';
  const isMisc =
    router.pathname === '/shopping' ||
    router.pathname === '/account/vip' ||
    router.pathname === '/share' ||
    router.pathname === '/mobile' ||
    router.pathname === '/fandom' ||
    router.pathname === '/fandom-article' ||
    router.pathname.startsWith('/fandom/');

  let mainClass = 'flex-1 pt-[88px] md:pt-[56px]';
  // 线上实测（2026-11-13）：/account/profile 的 main 只有 lg 下才 flex-1，
  // 移动端按内容高度撑开，页脚紧随其后（其余路由为 flex-1）
  if (router.pathname === '/account/profile') mainClass = 'lg:flex-1';
  else if (isForYou) mainClass = 'flex-1 pt-0 pb-0 overflow-hidden';
  else if (isEpisode) mainClass = 'flex-1 lg:pt-[68px] overflow-hidden';
  else if (isMessages) mainClass = 'flex-1 overflow-hidden';
  else if (
    isHome ||
    isContent ||
    hideHeader ||
    isBrowse ||
    isMyList ||
    isAccount ||
    isMisc
  )
    mainClass = 'flex-1';

  return (
    <div className="min-h-screen flex flex-col bg-surface">
      {!hideHeader && (isEpisode ? <div className="hidden lg:block"><Header /></div> : <Header />)}
      <main className={mainClass}>{children}</main>
      {!hideFooter && <Footer />}
      {!hideBottomNav && <BottomNav />}
    </div>
  );
}
