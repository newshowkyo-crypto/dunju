import Head from 'next/head';
import { useEffect, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { ToastContainer } from 'react-toastify';
import TablerIcon from './TablerIcon';
import { i18n } from '../lib/i18n';

const SECTIONS = [
  {
    title: 'menu',
    items: [
      { href: '/dashboard', icon: 'layout-dashboard' },
      { href: '/user', icon: 'users' },
    ],
  },
  {
    title: 'filmManagement',
    items: [
      { href: '/filmCategory', icon: 'movie' },
      { href: '/filmList', icon: 'clipboard-data' },
      { href: '/episodeList', icon: 'video' },
      { href: '/banner', icon: 'image' },
    ],
  },
  {
    title: 'package',
    items: [
      { href: '/coinPlan', icon: 'coins' },
      { href: '/vipPlan', icon: 'vip' },
      { href: '/market', icon: 'globe' },
      { href: '/orderHistory', icon: 'history' },
    ],
  },
  {
    title: 'general',
    items: [
      { href: '/reward', icon: 'award' },
      { href: '/credentials', icon: 'lock' },
      { href: '/reports', icon: 'alert' },
      { href: '/setting', icon: 'settings' },
      { href: '/profile', icon: 'user-circle' },
    ],
  },
];

const PARENT = {
  '/ViewShortVideo': '/episodeList',
  '/viewProfile': '/user',
  '/viewProfileHistory': '/user',
  '/settingPage': '/setting',
  '/coinPlanHistory': '/coinPlan',
};

export default function Layout({ children, t = i18n.zh, lang = 'zh', setLang, canLeave }) {
  const router = useRouter();
  const drawer = useRef(null);
  const current = PARENT[router.pathname] || router.pathname;
  const section = SECTIONS.find(({ items }) => items.some(({ href }) => href === current));
  const labels = t.sidebar;
  const detailTitle = {
    '/viewProfile': lang === 'zh' ? '用户资料' : 'User profile',
    '/viewProfileHistory': lang === 'zh' ? '用户流水' : 'Account history',
    '/ViewShortVideo': lang === 'zh' ? '剧集详情' : 'Episodes',
    '/coinPlanHistory': lang === 'zh' ? '套餐记录' : 'Plan history',
  }[router.pathname];
  const close = () => drawer.current?.close();

  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 992px)');
    desktop.addEventListener('change', close);
    return () => desktop.removeEventListener('change', close);
  }, []);

  const navigate = (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (canLeave && !canLeave()) event.preventDefault();
    else close();
  };
  const logout = () => {
    if (canLeave && !canLeave()) return;
    localStorage.removeItem('admin_token');
    sessionStorage.removeItem('isAuth');
    router.replace('/login');
  };

  const navigation = (
    <div className="ops-nav">
      <div className="ops-brand">
        <img src="/media/brand-152.webp" width="32" height="32" alt="" />
        LumeDrama
        <button type="button" className="ops-icon d-lg-none" onClick={close} aria-label={t.common.close}>
          <TablerIcon name="close" />
        </button>
      </div>
      <nav aria-label={labels.menu}>
        {SECTIONS.map(({ title, items }) => (
          <section key={title}>
            <h2>{labels[title]}</h2>
            {items.map(({ href, icon }) => (
              <Link href={href} key={href} prefetch={false} onClick={navigate}
                aria-current={href === current ? (router.pathname === href ? 'page' : 'location') : undefined}>
                <TablerIcon name={icon} size={19} />
                {labels[href.slice(1)]}
              </Link>
            ))}
          </section>
        ))}
      </nav>
      <button type="button" className="ops-logout" onClick={logout}>
        <TablerIcon name="logout-2" size={19} />{labels.logOut}
      </button>
    </div>
  );

  return (
    <div className="ops-shell" lang={lang}>
      <Head><title>{(detailTitle || labels[current.slice(1)] || labels.menu) + ' · LumeDrama'}</title></Head>
      <aside className="ops-rail">{navigation}</aside>
      <dialog className="ops-drawer" ref={drawer} aria-label={labels.menu}
        onClick={(e) => { if (e.target === drawer.current) close(); }}>
        {navigation}
      </dialog>
      <div className="ops-workspace">
        <header className="ops-top">
          <button type="button" className="ops-icon d-lg-none" aria-label={labels.menu}
            aria-haspopup="dialog" onClick={() => drawer.current.showModal()}>
            <TablerIcon name="menu" />
          </button>
          {section && <span className="ops-location">
            <span>{labels[section.title]}<TablerIcon name="chevron-right" size={15} /></span>
            {labels[current.slice(1)]}
          </span>}
          {setLang && (
            <select aria-label={lang === 'zh' ? '界面语言' : 'Language'} value={lang}
              onChange={(e) => setLang(e.target.value)}>
              {Object.keys(i18n).map((code) => (
                <option key={code} value={code}>{new Intl.DisplayNames([code], { type: 'language' }).of(code)}</option>
              ))}
            </select>
          )}
          <Link href="/profile" onClick={navigate} className="ops-icon" aria-label={labels.profile}>
            <TablerIcon name="user-circle" />
          </Link>
        </header>
        <main className="ops-main">
          <ToastContainer limit={2} position="bottom-right" hideProgressBar />
          {children}
        </main>
      </div>
    </div>
  );
}
