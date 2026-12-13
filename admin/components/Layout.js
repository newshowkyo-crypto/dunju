import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { ToastContainer } from 'react-toastify';
import TablerIcon from './TablerIcon';
import { i18n } from '../lib/i18n';

// 原版后台侧边栏结构（SSR 实测）：
// mainContainer > containerLeft(mainSidebar > sideBar.webSidebar) + containerRight(mainNavbar.webNav + mainAdmin.ml-4 > main.comShow)
const SECTIONS = [
  {
    title: '菜单',
    items: [
      { href: '/dashboard', label: '仪表盘', icon: 'layout-dashboard' },
      { href: '/user', label: '用户', icon: 'users' },
    ],
  },
  {
    title: '影片管理',
    items: [
      { href: '/filmCategory', label: '影片分类', icon: 'movie' },
      { href: '/filmList', label: '影片列表', icon: 'clipboard-data' },
      { href: '/episodeList', label: '剧集列表', icon: 'video' },
      { href: '/banner', label: '横幅管理', icon: 'photo' },
    ],
  },
  {
    title: '套餐',
    items: [
      { href: '/coinPlan', label: '金币套餐', icon: 'coins' },
      { href: '/vipPlan', label: 'VIP 套餐', icon: 'vip' },
      { href: '/market', label: '市场报价', icon: 'globe' },
      { href: '/orderHistory', label: '订单记录', icon: 'history' },
    ],
  },
  {
    title: '通用',
    items: [
      { href: '/reward', label: '奖励', icon: 'award' },
      { href: '/credentials', label: '凭证中心', icon: 'lock' },
      { href: '/reports', label: '举报处理', icon: 'alert' },
      { href: '/setting', label: '设置', icon: 'settings' },
      { href: '/profile', label: '个人资料', icon: 'user-circle' },
    ],
  },
];

function SideItem({ href, label, icon, active, onLogout, pathname }) {
  const cls = active ? 'activeMenu' : 'false';
  if (href === '/logout') {
    return (
      <ul className="mainMenu">
        <li value={label}>
          <a className={cls} href={`${pathname}#`} onClick={onLogout}>
            <div>
              <TablerIcon name={icon} className="" />
              <span className="text-capitalize">{label}</span>
            </div>
          </a>
          <ul className="subMenu transform0"></ul>
        </li>
      </ul>
    );
  }
  return (
    <ul className="mainMenu">
      <li value={label}>
        <Link href={href} className={cls}>
          <div>
            <TablerIcon name={icon} className="cursorPointer" />
            <span className="text-capitalize">{label}</span>
          </div>
        </Link>
        <ul className="subMenu transform0"></ul>
      </li>
    </ul>
  );
}

export default function Layout({ children, t, lang, setLang }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onToggle = () => setOpen((v) => !v);
    const el = document.getElementById('toggle');
    if (el) el.addEventListener('click', onToggle);
    return () => {
      if (el) el.removeEventListener('click', onToggle);
    };
  }, []);

  const handleLogout = () => {
    localStorage.removeItem('admin_token');
    sessionStorage.removeItem('isAuth');
    router.push('/login');
  };

  const isActive = (href) => {
    if (href === '/dashboard') return router.pathname === '/dashboard' || router.pathname === '/';
    return router.pathname.startsWith(href.split('?')[0]);
  };

  return (
    <div className="mainContainer d-flex w-100">
      <div className="containerLeft">
        <div className="mainSidebar">
          <div className={`sideBar webSidebar${open ? ' ' : ''}`}>
            <div className="sideBarLogo">
              <Link href="/dashboard" className="d-flex align-items-center cursor-pointer">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/media/mainLogo.9b0103f3.png" width={35} height={35} alt="logo" />
                <span className="fs-3 fw-bold" style={{ color: '#e83a57' }}>
                  LumeDrama
                </span>
              </Link>
            </div>
            <div className="navigation">
              {SECTIONS.map((sec) => (
                <div key={sec.title}>
                  <p className="sideBarTitle">{sec.title}</p>
                  <nav style={{ borderRadius: 10, color: '#997CFA' }}>
                    {sec.items.map((it) => (
                      <SideItem
                        key={it.href}
                        {...it}
                        active={isActive(it.href)}
                      />
                    ))}
                  </nav>
                </div>
              ))}
              <nav style={{ borderRadius: 10, color: '#997CFA' }}>
                <SideItem
                  href="/logout"
                  label="退出登录"
                  icon="logout-2"
                  active={false}
                  onLogout={handleLogout}
                  pathname={router.pathname}
                />
              </nav>
            </div>
            <div className="boxCenter mt-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/media/DownArrow.4cf53b7a.svg"
                alt="DownArrow"
                style={{ transition: '0.5s' }}
                className="text-center mx-auto cursor false"
              />
            </div>
          </div>
        </div>
        <div className="mobSidebar d-lg-none"></div>
      </div>

      <div className="containerRight w-100 ">
        <div className="mainNavbar webNav me-4">
          <div className="row">
            <div className="navBox ">
              <div style={{ padding: '0px 20px' }}>
                <div className="navBar boxBetween px-4 " style={{ padding: '10px 0px' }}>
                  <div className="navToggle " id="toggle">
                    <svg
                      className="MuiSvgIcon-root MuiSvgIcon-fontSizeMedium css-vubbuv"
                      focusable="false"
                      aria-hidden="true"
                      viewBox="0 0 24 24"
                      data-testid="MenuIcon"
                    >
                      <path d="M3 18h18v-2H3zm0-5h18v-2H3zm0-7v2h18V6z"></path>
                    </svg>
                  </div>
                  <div className=""></div>
                  <div className="col-4 logo-show-nav">
                    <div className="sideBarLogo boxCenter">
                      <Link href="/dashboard" className="d-flex align-items-center">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src="/media/logo.dd1f2c55.svg" width={40} height={40} alt="logo" />
                        <span className="fs-3 fw-bold">LumeDrama</span>
                      </Link>
                    </div>
                  </div>
                  <div className="col-7">
                    <div className="navIcons d-flex align-items-center justify-content-end">
                      <select
                        className="form-select form-select-sm me-3"
                        style={{ width: 'auto', cursor: 'pointer' }}
                        aria-label="Language"
                        value={lang || 'zh'}
                        onChange={(e) => setLang && setLang(e.target.value)}
                      >
                        {Object.keys(i18n).map((code) => (
                          <option key={code} value={code}>
                            {code === 'zh' ? '中文' : code.toUpperCase()}
                          </option>
                        ))}
                      </select>
                      <div
                        className="pe-4 cursor"
                        style={{ backgroundColor: 'inherit', position: 'relative' }}
                      ></div>
                      <div
                        className="pe-4 ml-1"
                        style={{ backgroundColor: 'inherit', marginLeft: 10 }}
                      >
                        <span
                          style={{
                            cursor: 'pointer',
                            fontSize: 16,
                            textTransform: 'capitalize',
                          }}
                        ></span>
                      </div>
                      <div className="cursor">
                        <Link href="/profile" style={{ backgroundColor: 'inherit' }}></Link>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div className="mainAdmin ml-4">
          <div className="mobSidebar-bg  d-none"></div>
          <main className="comShow">
            <div className="Toastify">
              <ToastContainer />
            </div>
            {children}
          </main>
        </div>
      </div>
    </div>
  );
}
