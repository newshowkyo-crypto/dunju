import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useApp } from '../lib/store';
import { useMediaQuery, useUI } from '../lib/ui';
import { LANGS } from '../lib/i18n';
import { api, assetUrl, episodeHref, listCategory, searchContent, fetchInboxUnreadCount } from '../lib/api';
import { useSiteBrand } from '../lib/brand';

// 复刻原版模块 6775（Header 及其子组件 I/S/A/N/D/x/v）与模块 6628（useMediaQuery）
// 资源映射对齐原版模块 1811 的 k.HN / k.o_

const ASSETS = {
  logo: '/assets/brand/lume.svg',
  profileImage: '/assets/images/profileImage.png',
  home: '/assets/images/home.png',
  homeActive: '/assets/images/homeFill.png',
  forYou: '/assets/images/reel.png',
  forYouActive: '/assets/images/reelFilled.png',
  rewards: '/assets/images/reward.svg',
  myList: '/assets/images/list.png',
  myListActive: '/assets/images/listFilled.png',
  profile: '/assets/images/profile.png',
  profileActive: '/assets/images/profileFill.png',
  search: '/assets/images/search.svg',
  filter: '/assets/images/filter.svg',
  message: '/assets/images/message.svg',
  coin: '/assets/images/coin.svg',
  nothing: '/assets/images/nothing.webp',
};

// 原版模块 L：桌面导航项（顺序/文案与线上原版一致）
const NAV_ITEMS = [
  // 线上实测：剧集项在 /genres（含裸地址与 ?s=）、/filter（含查询串）与 /movie-genres/* 上均为高亮态
  { href: '/movie-genres/All-movies', key: 'navigation.series', match: (p) => p === '/genres' || p === '/filter' || p.startsWith('/movie-genres') },
  { href: '/for-you', key: 'navigation.forYou', match: (p) => p === '/for-you' },
  { href: '/ranking', key: 'navigation.ranking', match: (p) => p === '/ranking' },
  { href: '/new', key: 'nav.newHot', match: (p) => p === '/new' },
  { href: '/my-list', key: 'navigation.myList', match: (p) => p === '/my-list' },
];

// 线上实测：/movie-genres/All-movies 使用独立的站头导航（探索 / 新剧 / 分类 / 排行榜）
const ALL_MOVIES_NAV = [
  { href: '/', key: 'navigation.explore', match: () => false },
  { href: '/new', key: 'navigation.new', match: () => false },
  { href: '/movie-genres/All-movies', key: 'navigation.genre', match: () => true },
  { href: '/ranking', key: 'navigation.ranking', match: () => false },
];

// 移动端头部胶囊（原版顺序：剧集 / 排行榜 / 我的片单 / 会员）
const MOBILE_PILLS = [
  { href: '/movie-genres/All-movies', key: 'navigation.series', match: (p) => p === '/genres' || p === '/filter' || p.startsWith('/movie-genres') },
  { href: '/ranking', key: 'navigation.ranking', match: (p) => p === '/ranking' },
  { href: '/my-list', key: 'navigation.myList', match: (p) => p === '/my-list' },
];

function CloseIcon({ className = 'w-6 h-6' }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
    </svg>
  );
}

function ChevronIcon({ open }) {
  return (
    <svg
      className={`w-5 h-5 transition-transform ${open ? 'rotate-180' : ''}`}
      fill="none"
      stroke="currentColor"
      viewBox="0 0 24 24"
    >
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 9l-7 7-7-7" />
    </svg>
  );
}

function ClockIcon({ className = 'w-6 h-6' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <circle cx="12" cy="12" r="9"></circle>
      <path d="M12 7v5l3 3" strokeLinecap="round" strokeLinejoin="round"></path>
    </svg>
  );
}

function PhoneIcon({ className = 'w-6 h-6' }) {
  return (
    <svg
      className={className}
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect width="10" height="14" x="3" y="8" rx="2"></rect>
      <path d="M5 4a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2h-2.4"></path>
      <path d="M8 18h.01"></path>
    </svg>
  );
}

// 原版会员皇冠图标（header 胶囊与“会员专属”区块共用）
function CrownIcon({ className = 'shrink-0 w-3.5 h-3.5' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M3.8 16.8 6 7.5l3.8 5.2L12 5.2l2.2 7.5L18 7.5l2.2 9.3H3.8Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <rect x="3.5" y="17.4" width="17" height="2.4" rx="0.7" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

// 原版金币胶囊（未登录显示 0）
function CoinPill() {
  const { t, user, mounted } = useApp();
  // 首帧（含 hydration）一律显示 0：user 由本地缓存同步恢复，若首帧直接读缓存会与服务端渲染的 0 不一致
  const coins = mounted ? (user?.coin ?? 0) : 0;
  return (
    <button type="button" className="header-coin-pill" aria-label={t('navigation.coins')}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={ASSETS.coin} alt="" className="w-5 h-5" />
      <span className="text-sm font-medium leading-none tabular-nums">{coins}</span>
    </button>
  );
}

// 原版 I：搜索（桌面 hover/点击弹出自动补全；移动端点击进搜索页）
function SearchBox() {
  const { push } = useRouter();
  const { t, user } = useApp();
  const isMobile = useMediaQuery('(max-width: 767px)');
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const inputRef = useRef(null);
  const timerRef = useRef(null);
  const [composing, setComposing] = useState(false);
  const [failed, setFailed] = useState(false);
  const searchRef = useRef(null);
  useEffect(() => {
    if (!open) return;
    const close = (e) => { if (!searchRef.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);

  useEffect(() => {
    if (!open || isMobile) return undefined;
    const timer = window.setTimeout(() => {
      if (inputRef.current) inputRef.current.focus();
    }, 50);
    return () => window.clearTimeout(timer);
  }, [open, isMobile]);

  useEffect(() => {
    if (!open || isMobile) return undefined;
    let alive = true;
    setFailed(false);
    if (!query.trim() || composing) {
      setResults([]);
      setLoading(false);
      return undefined;
    }
    setLoading(true);
    timerRef.current = setTimeout(() => {
      searchContent(query.trim())
        .then((res) => {
          if (!res?.status) throw new Error();
          if (alive) setResults((res.searchData || res.data || []).slice(0, 8));
        })
        .catch(() => { if (alive) { setFailed(true); setResults([]); } })
        .finally(() => { if (alive) setLoading(false); });
    }, 350);
    return () => {
      alive = false;
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [query, open, isMobile, user?._id, composing]);

  const pick = (movie) => {
    push(episodeHref(movie, 1));
    setOpen(false);
    setQuery('');
    setResults([]);
  };

  const viewAll = () => {
    const q = query.trim();
    push(q ? `/search?keyword=${encodeURIComponent(q)}` : '/search');
    setOpen(false);
    setQuery('');
    setResults([]);
  };

  return (
    <div
      className="relative"
      ref={searchRef}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
    >
      <button
        type="button"
        onClick={() => {
          if (isMobile) {
            push('/search');
            return;
          }
          setOpen(true);
        }}
        className="text-white hover:text-gray-300 flex flex-col items-center justify-center"
        aria-expanded={open}
        aria-label={t('navigation.search')}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={ASSETS.search} alt="" className="w-6 h-6" />
        <span className="hidden xl:block text-sm font-normal">{t('navigation.search')}</span>
      </button>
      {open && !isMobile && (
        <div className="absolute right-0 top-full mt-2 w-[360px] bg-[#222] rounded-lg shadow-xl p-3 z-[100]">
          <div className="flex items-center gap-2 bg-[#111] rounded-lg px-3 py-2 border border-white/10">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={ASSETS.search} alt="" className="w-4 h-4 opacity-60" />
            <input
              ref={inputRef}
              type="search"
              aria-label={t('navigation.search')}
              maxLength={160}
              onCompositionStart={() => setComposing(true)}
              onCompositionEnd={() => setComposing(false)}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (composing || e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === 'Enter') viewAll();
                if (e.key === 'Escape') setOpen(false);
              }}
              placeholder={t('navigation.search')}
              className="flex-1 bg-transparent text-white text-sm outline-none placeholder:text-white/40"
            />
          </div>
          <div className="mt-2 max-h-[320px] overflow-y-auto">
            {loading && <p className="text-white/50 text-sm px-2 py-3">{t('common.loading')}</p>}
            {!composing && !loading && query.trim() && results.length === 0 && (
              <p className="text-white/50 text-sm px-2 py-3">{t(failed ? 'content.loadFailed' : 'search.noMoviesFound')}</p>
            )}
            {!loading &&
              results.map((m) => (
                <button
                  key={m._id}
                  type="button"
                  onClick={() => pick(m)}
                  className="w-full flex items-center gap-3 p-2 rounded-lg hover:bg-white/5 text-left"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={assetUrl(m.localized?.thumbnail || m.thumbnail) || ASSETS.nothing}
                    alt=""
                    className="w-10 h-14 object-cover rounded"
                  />
                  <span className="text-white text-sm line-clamp-2 flex-1">{m.localized?.name || m.name}</span>
                </button>
              ))}
          </div>
          {query.trim() && (
            <button
              type="button"
              onClick={viewAll}
              className="w-full mt-2 py-2 text-sm text-[#f5315e] hover:text-[#ff512c] text-center"
            >
              {t('search.viewAllResults')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// 原版 S：下载（hover 弹出 QR 二维码卡片）
function DownloadButton() {
  const { push } = useRouter();
  const { t } = useApp();
  const [open, setOpen] = useState(false);
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const qr = `https://api.qrserver.com/v1/create-qr-code/?size=100x100&data=${encodeURIComponent(
    origin || 'https://storyweb.codderlab.com'
  )}`;

  return (
    <div
      className="relative hidden md:inline-block text-left"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        aria-label={t('navigation.download')}
        onClick={() => push('/mobile')}
        className="text-white hover:text-gray-300 flex flex-col items-center"
      >
        <PhoneIcon />
        <span className="hidden xl:block text-sm font-normal">{t('navigation.download')}</span>
      </button>
      {open && (
        <div
          className="absolute right-1/2 left-1/2 -translate-x-1/2 z-50 mt-2 w-[350px] bg-black text-white p-4 rounded-xl shadow-lg flex items-center gap-4"
          onMouseEnter={() => setOpen(true)}
          onMouseLeave={() => setOpen(false)}
        >
          <div className="flex flex-col justify-center">
            <p className="font-semibold text-sm">
              {t('qrDownload.scanQRCodeToDownloadApp', { appName: t('appName') })}
            </p>
            <span className="text-xs text-white/70 mt-2">{t('qrDownload.downloadOnIOSOrAndroid')}</span>
          </div>
          <div className="relative p-[6px] bg-white rounded-lg shrink-0">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={qr} alt="" width="100" height="100" className="rounded" />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={ASSETS.logo}
              alt=""
              className="absolute top-1/2 left-1/2 w-6 h-6 -translate-x-1/2 -translate-y-1/2 rounded"
            />
          </div>
        </div>
      )}
    </div>
  );
}

// 原版 A：历史 / 我的列表 hover 面板
function HistoryPanel() {
  const { push } = useRouter();
  const { t, user } = useApp();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState('history');
  const [history, setHistory] = useState([]);
  const [list, setList] = useState([]);

  useEffect(() => {
    if (!user?._id) return;
    const qs = `?userId=${user._id}`;
    api
      .get(`/api/client/movieSeries/fetchMediaCollection${qs}`)
      .then((res) => {
        if (res && res.status) setHistory((res.videos || []).slice(0, 12));
      })
      .catch(() => {});
    api
      .get(`/api/client/userVideoList/getAllVideosAddedToMyListByUser${qs}`)
      .then((res) => {
        if (res && res.status) {
          setList(
            (res.videos || res.data || [])
              .slice(0, 12)
              .map((e) => {
                const ms = e.movieSeries || e;
                return {
                  _id: ms._id,
                  name: ms.name || ms.movieSeriesName,
                  thumbnail: ms.thumbnail,
                  currentEpisode: e.currentEpisode || 1,
                };
              })
          );
        }
      })
      .catch(() => {});
  }, [user?._id]);

  const go = (item) => {
    const ep = item?.currentEpisode || 1;
    push(episodeHref(item, ep));
    setOpen(false);
  };

  const items = tab === 'history' ? history : list;
  const empty = items.length === 0;

  return (
    <div
      className="relative hidden md:block"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        className="text-white hover:text-gray-300 flex flex-col items-center justify-center"
        aria-expanded={open}
        aria-label={t('navigation.history')}
        onClick={() => setOpen((prev) => !prev)}
      >
        <ClockIcon />
        <span className="hidden xl:block text-sm font-normal">{t('navigation.history')}</span>
      </button>
      {open && (
        <div className="bg-[#222222] text-white rounded-md shadow-lg p-3 w-[300px] absolute right-0 top-full mt-1 z-[100]">
          <div className="flex justify-between items-center pb-2">
            <button
              type="button"
              className={`text-lg w-full text-center cursor-pointer font-normal ${
                tab === 'history' ? 'text-red-500' : 'text-gray-400'
              }`}
              onClick={() => setTab('history')}
            >
              {t('navigation.history')}
            </button>
            <button
              type="button"
              className={`text-lg w-full text-center cursor-pointer font-normal ${
                tab === 'list' ? 'text-red-500' : 'text-gray-400'
              }`}
              onClick={() => setTab('list')}
            >
              {t('navigation.myList')}
            </button>
          </div>
          <div className="mt-4">
            {empty ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={ASSETS.nothing} alt="" className="w-full max-w-[200px] mx-auto" />
            ) : (
              <>
                {items.slice(0, 3).map((item) => (
                  <div
                    key={item._id}
                    className="flex gap-3 cursor-pointer rounded-md transition mt-5 first:mt-0"
                    onClick={() => go(item)}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={item.thumbnail}
                      alt={item.name}
                      className="w-[84px] h-[112px] object-cover rounded-md shrink-0"
                    />
                    <div className="flex flex-col min-w-0">
                      <span className="text-lg leading-tight line-clamp-2 font-normal">{item.name}</span>
                      {tab === 'history' && item.currentEpisode && (
                        <span className="text-sm text-gray-400 mt-3 font-normal">
                          {t('navigation.playedToEpisode', { episode: item.currentEpisode })}
                        </span>
                      )}
                    </div>
                  </div>
                ))}
                {items.length > 3 && (
                  <div
                    className="mt-4 flex justify-center items-center"
                    onClick={() => {
                      push(tab === 'history' ? '/' : '/my-list');
                      setOpen(false);
                    }}
                  >
                    <span className="text-sm text-red-500 cursor-pointer flex gap-2 items-center font-normal">
                      {t('navigation.more')}
                      <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor">
                        <path d="M8 5v14l11-7z" />
                      </svg>
                    </span>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// 原版 N：个人资料 hover 面板
function ProfilePopover({ onClose }) {
  const { t, user, isAuth } = useApp();
  const { push } = useRouter();
  const { openLogin, openLogout } = useUI();
  const items = [
    { href: '/account/profile', label: t('profile.myAccount') },
    { href: '/account/wallet', label: t('profile.myWallet') },
    { href: '/my-list', label: t('dashboard.myList') },
    { href: '/shopping', label: t('profile.topUp') },
    { href: '/account/settings', label: t('account.settings') },
  ];
  const go = (href) => {
    if (onClose) onClose();
    if (!isAuth) {
      openLogin(href);
      return;
    }
    push(href);
  };

  return (
    <div className="animate-fadeIn rounded-xl border border-white/10 bg-[#1c1c1c] shadow-2xl overflow-hidden">
      <div className="flex items-center gap-3 p-4 border-b border-white/10">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={ASSETS.profileImage}
          alt=""
          width="48"
          height="48"
          className="rounded-full object-cover shrink-0"
        />
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-white truncate">
            {isAuth ? user?.name || user?.email || t('auth.profile') : t('auth.guest')}
          </p>
          {isAuth && (
            <p className="text-sm text-demo-pink font-medium">
              {'\u{1FA99} '}
              {user?.coin ?? 0} {t('account.coins')}
            </p>
          )}
        </div>
      </div>
      <nav className="py-2">
        {items.map((it) => (
          <button
            key={it.href}
            type="button"
            onClick={() => go(it.href)}
            className="w-full text-left px-4 py-2.5 text-sm text-white/90 hover:bg-white/5 hover:text-demo-pink transition"
          >
            {it.label}
          </button>
        ))}
        {isAuth && (
          <button
            type="button"
            onClick={() => {
              if (onClose) onClose();
              openLogout();
            }}
            className="w-full text-left px-4 py-2.5 text-sm text-red-400 hover:bg-red-500/10 transition"
          >
            {t('nav.signOut')}
          </button>
        )}
        {!isAuth && (
          <div className="px-4 py-3">
            <Link
              href={`/login?redirect=${encodeURIComponent('/account')}`}
              onClick={onClose}
              className="btn-demo block text-center py-2 rounded-lg text-sm font-semibold"
            >
              {t('nav.signIn')}
            </Link>
          </div>
        )}
      </nav>
    </div>
  );
}

// 原版 v（header 变体）：语言切换 hover 下拉
function LanguageSwitcher({ className = '' }) {
  const { t, lang, setLang } = useApp();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const current = LANGS.find((l) => l.code === lang) || LANGS[0];

  useEffect(() => {
    const onDown = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  return (
    <div className={`relative ${className}`} ref={ref} onMouseLeave={() => setOpen(false)}>
      <button
        type="button"
        onClick={() => setOpen(true)}
        onMouseEnter={() => setOpen(true)}
        className="flex items-center space-x-2 text-white hover:text-gray-300 transition-colors duration-200 p-1.5 md:p-2 rounded-lg hover:bg-white/10"
        title={t('common.language')}
        aria-label={t('common.language')}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={`https://flagcdn.com/w40/${current.flag || 'us'}.png`}
          alt=""
          className="w-6 h-4 object-cover"
        />
        <span className="hidden lg:block text-sm font-medium">{current.name}</span>
      </button>
      {open && (
        <div
          className="absolute right-0 top-full mt-1 z-[100] w-48 max-h-64 overflow-y-auto main-scrollbar rounded-xl border border-white/10 shadow-xl py-1"
          style={{ backgroundColor: '#222222' }}
        >
          {LANGS.map((l) => (
            <button
              key={l.code}
              type="button"
              onClick={() => {
                setLang(l.code);
                setOpen(false);
                // L33：手选语言同步到标准地区 URL，链接可分享且刷新后保持。
                if (router.locale !== l.tag) {
                  router.push(router.asPath, router.asPath, { locale: l.tag });
                }
              }}
              className={`w-full flex items-center gap-2 px-3 py-2 text-sm text-left hover:bg-white/10 font-normal ${
                l.code === lang ? 'text-demo-pink' : 'text-white/80'
              }`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`https://flagcdn.com/w20/${l.flag || 'us'}.png`}
                alt=""
                className="w-5 h-3 object-cover"
              />
              <span className="truncate">{l.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// 原版 D：筛选弹窗（类型 / 语言 / 排序）
function FilterModal({ isOpen, onClose }) {
  const { push, query, asPath } = useRouter();
  const dialog = useRef(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const { t } = useApp();
  const [categories, setCategories] = useState([]);
  const [selectedCats, setSelectedCats] = useState([]);
  const [selectedLangs, setSelectedLangs] = useState([]);
  const [sortBy, setSortBy] = useState('');
  const [catLoading, setCatLoading] = useState(true);
  const [genreOpen, setGenreOpen] = useState(true);
  const [langOpen, setLangOpen] = useState(true);
  const [sortOpen, setSortOpen] = useState(true);

  useEffect(() => {
    if (!isOpen) return;
    const split = (values) => [values || ''].flat().flatMap((v) => v.split(',')).filter(Boolean);
    setSelectedCats(split(query.categories));
    setSelectedLangs(split(query.languages));
    setSortBy(query.sortBy || '');
    const el = dialog.current;
    const before = document.body.style.overflow;
    el.showModal();
    document.body.style.overflow = 'hidden';
    return () => {
      el.close();
      document.body.style.overflow = before;
    };
  }, [isOpen, asPath]);

  useEffect(() => {
    if (!isOpen) return;
    let alive = true;
    setCatLoading(true);
    setFailed(false);
    listCategory(1, 100)
      .then((res) => {
        if (!res?.status) throw new Error();
        if (alive) setCategories(res.data || []);
      })
      .catch(() => { if (alive) setFailed(true); })
      .finally(() => { if (alive) setCatLoading(false); });
    return () => { alive = false; };
  }, [isOpen, retry]);

  const hasFilter = selectedCats.length > 0 || selectedLangs.length > 0 || sortBy !== '';
  const toggleCat = (id) =>
    setSelectedCats((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  const toggleLang = (code) =>
    setSelectedLangs((cur) => (cur.includes(code) ? cur.filter((x) => x !== code) : [...cur, code]));

  if (!isOpen) return null;

  return (
    <dialog ref={dialog} className="discovery-filter" aria-labelledby="discovery-filter-title"
      onCancel={onClose} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div
        className="discovery-filter-panel"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between p-6 border-b border-gray-700">
          <h2 id="discovery-filter-title" className="text-lg md:text-xl font-bold text-white">{t('filter.title')}</h2>
          <button
            type="button"
            onClick={onClose}
            className="text-white hover:text-gray-300 transition-colors"
            aria-label={t('common.cancel')}
          >
            <CloseIcon />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          <div>
            <button
              type="button"
              aria-expanded={genreOpen}
              onClick={() => setGenreOpen((v) => !v)}
              className="w-full flex items-center justify-between text-white mb-4"
            >
              <span className="text-base md:text-lg font-semibold">{t('navigation.genre')}</span>
              <ChevronIcon open={genreOpen} />
            </button>
            {genreOpen && (
              <div id="genreScrollArea" className="max-h-[80px] overflow-y-auto">
                <div className="flex flex-wrap gap-2">
                  {categories.map((c) => (
                    <button
                      key={c._id}
                      type="button"
                      aria-pressed={selectedCats.includes(c._id)} onClick={() => toggleCat(c._id)}
                      className={`px-4 py-2 rounded-full text-sm capitalize text-white ${
                        selectedCats.includes(c._id) ? 'bg-[#f5315e]' : 'bg-[#272727]'
                      }`}
                    >
                      {c.name}
                    </button>
                  ))}
                </div>
                {failed && <button className="catalog-alert" onClick={() => setRetry((n) => n + 1)}>{t('content.loadFailed')} · {t('common.retry')}</button>}
                {catLoading && <p className="text-gray-400 text-xs mt-2">{t('common.loading')}</p>}
              </div>
            )}
          </div>
          <div>
            <button
              type="button"
              aria-expanded={langOpen}
              onClick={() => setLangOpen((v) => !v)}
              className="w-full flex items-center justify-between text-white mb-4"
            >
              <span className="text-base md:text-lg font-semibold">{t('language.language')}</span>
              <ChevronIcon open={langOpen} />
            </button>
            {langOpen && (
              <div id="languageScrollArea" className="max-h-[80px] overflow-y-auto">
                <div className="flex flex-wrap gap-2">
                  {LANGS.map((l) => (
                    <button
                      key={l.code}
                      type="button"
                      aria-pressed={selectedLangs.includes(l.code)} onClick={() => toggleLang(l.code)}
                      className={`px-4 py-2 rounded-full text-sm capitalize text-white ${
                        selectedLangs.includes(l.code) ? 'bg-[#f5315e]' : 'bg-[#272727]'
                      }`}
                    >
                      {l.name}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
          <div>
            <button
              type="button"
              aria-expanded={sortOpen}
              onClick={() => setSortOpen((v) => !v)}
              className="w-full flex items-center justify-between text-white mb-4"
            >
              <span className="text-base md:text-lg font-semibold">{t('filter.sortBy')}</span>
              <ChevronIcon open={sortOpen} />
            </button>
            {sortOpen && (
              <div className="flex flex-wrap gap-2">
                {['popular', 'latest'].map((s) => (
                  <button
                    key={s}
                    type="button"
                    aria-pressed={sortBy === s} onClick={() => setSortBy(s)}
                    className={`px-4 py-2 rounded-full text-sm capitalize text-white ${
                      sortBy === s ? 'bg-[#f5315e]' : 'bg-[#272727]'
                    }`}
                  >
                    {t('filter.' + s)}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
        <div className="p-6 border-t border-gray-700 flex gap-4">
          <button
            type="button"
            onClick={() => {
              setSelectedCats([]);
              setSelectedLangs([]);
              setSortBy('');
              push('/filter');
              onClose();
            }}
            disabled={!hasFilter}
            className={`flex-1 px-6 py-3 rounded-lg font-semibold ${
              hasFilter ? 'bg-white text-black' : 'bg-gray-600 text-gray-300 opacity-50 cursor-not-allowed'
            }`}
          >
            {t('filter.reset')}
          </button>
          <button
            type="button"
            onClick={() => {
              if (!hasFilter) return;
              const parts = [];
              selectedCats.forEach((c) => parts.push(`categories=${encodeURIComponent(c)}`));
              selectedLangs.forEach((l) => parts.push(`languages=${encodeURIComponent(l)}`));
              if (sortBy) parts.push(`sortBy=${sortBy}`);
              push(`/filter${parts.length ? `?${parts.join('&')}` : ''}`);
              onClose();
            }}
            disabled={!hasFilter}
            className={`flex-1 px-6 py-3 rounded-lg font-semibold text-white ${
              hasFilter
                ? 'bg-gradient-to-r from-[#f5315e] via-[#f5315e] to-[#ff512c]'
                : 'bg-gray-600 opacity-50 cursor-not-allowed'
            }`}
          >
            {t('common.confirm')}
          </button>
        </div>
      </div>
    </dialog>
  );
}

// 原版 O：站点头部
export default function Header() {
  const router = useRouter();
  const { push } = router;
  const { t, isAuth, settings } = useApp();
  const { openLogin } = useUI();
  const isMobile = useMediaQuery('(max-width: 767px)');
  const [scrolled, setScrolled] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);

  const pathname = router.pathname;
  const showMobileTabs = !pathname.includes('/episodes/') && !pathname.startsWith('/account');
  // 线上实测：/account/* 路由的站头不渲染筛选、历史与头像入口（只剩消息/搜索/金币/语言）
  const isAccountRoute = pathname.startsWith('/account');
  // 线上实测：仅 /movie-genres/All-movies 使用另一套站头（探索/新剧/分类/排行榜 + 奖励/为你入口）
  const isAllMovies =
    pathname === '/movie-genres/[slug]' && router.query.slug === 'All-movies';

  const { name: brandName, logo: brandLogo } = useSiteBrand(settings);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 0);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [pathname]);

  const bgClass = useCallback(() => {
    if (isMobile) {
      return scrolled
        ? 'bg-gradient-to-b from-black via-black/90 to-transparent'
        : 'bg-transparent';
    }
    const homeLike = pathname === '/' || pathname === '/new' || pathname === '/ranking';
    return scrolled || !homeLike
      ? 'bg-black/50 backdrop-blur-md'
      : 'bg-gradient-to-b from-black/80 to-transparent';
  }, [scrolled, isMobile, pathname]);

// 线上实测（2026-11-14，原版模块 1531 + 8571）：
// 未读数取 getInboxUnreadCount?lastReadAt=<lume_inbox_last_read_at>，
// 并在自定义事件 lume-inbox-read 与窗口 focus 时重取（与原版一致）。
const [unread, setUnread] = useState(0);
useEffect(() => {
  let alive = true;
  const load = () =>
    fetchInboxUnreadCount(localStorage.getItem('lume_inbox_last_read_at') || '')
      .then((res) => {
        if (alive && res?.status) setUnread(Number(res.unreadCount) || 0);
      })
      .catch(() => {});
  load();
  window.addEventListener('lume-inbox-read', load);
  window.addEventListener('focus', load);
  return () => {
    alive = false;
    window.removeEventListener('lume-inbox-read', load);
    window.removeEventListener('focus', load);
  };
}, []);

  // 原版 F：未登录先弹登录（带 redirect），已登录直接跳转
  const guardedPush = (href) => {
    if (!isAuth) {
      openLogin(href);
      return;
    }
    push(href);
  };

  // 线上实测：裸 /genres 时剧集项指向 /genres?s=All-movies，其余路由指向 /movie-genres/All-movies
  const seriesHref =
    pathname === '/genres' && !router.query.s
      ? '/genres?s=All-movies'
      : '/movie-genres/All-movies';

  const desktopNav = (isAllMovies ? ALL_MOVIES_NAV : NAV_ITEMS).map((item) => (
    <Link
      key={item.key}
      href={item.key === 'navigation.series' ? seriesHref : item.href}
      className={`transition-colors font-normal text-lg md:text-base lg:text-lg xl:text-[20px] ${
        item.match(pathname) ? 'nav-gradient-active' : 'text-white'
      }`}
    >
      {t(item.key)}
    </Link>
  ));

  // All-movies 的移动端标签是导航式链接（非胶囊），且“分类”高亮
  const allMoviesTabs = ALL_MOVIES_NAV.map((item) => (
    <Link
      key={item.href}
      href={item.href}
      className={`transition-colors font-normal text-lg md:text-base lg:text-lg xl:text-[20px] ${
        item.match() ? 'nav-gradient-active' : 'text-white'
      }`}
    >
      {t(item.key)}
    </Link>
  ));

  const mobilePills = MOBILE_PILLS.map((item) => (
    <Link
      key={item.key}
      href={item.key === 'navigation.series' ? seriesHref : item.href}
      className={`mobile-nav-pill ${item.match(pathname) ? 'is-active' : ''}`}
    >
      {t(item.key)}
    </Link>
  ));

  return (
    <header id="site-header" className="fixed top-0 left-0 w-full z-40 bg-transparent">
      <div
        className={`pointer-events-none absolute inset-0 h-[180px] md:h-auto transition-all duration-300 ${bgClass()}`}
      />
      <div className="relative z-[90] md:z-50 pointer-events-auto px-[2vw] py-3 h-auto flex items-center justify-between">
        <div className="flex items-center min-w-0">
          <Link href="/" className="site-brand" aria-label={brandName || t('appName')}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={assetUrl(brandLogo) || ASSETS.logo} alt="" width="36" height="36"
              onError={(e) => { if (e.currentTarget.getAttribute('src') !== ASSETS.logo) e.currentTarget.src = ASSETS.logo; }} />
            <span>{brandName || t('appName')}</span>
          </Link>
          <nav className="hidden md:flex gap-3 lg:gap-5 xl:gap-8 items-center">{desktopNav}</nav>
        </div>

        <div className="flex items-center gap-3 md:gap-2 lg:gap-4 xl:gap-6 shrink-0">
          {isAllMovies ? (
            <>
              <SearchBox />
              <button
                type="button"
                className="text-white hover:text-gray-300 flex flex-col items-center justify-center flex md:hidden"
                aria-label={t('navigation.rewards')}
                onClick={() => guardedPush('/rewards')}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={ASSETS.rewards} alt="" className="w-6 h-6" />
              </button>
              <DownloadButton />
              <button
                type="button"
                className="text-white hover:text-gray-300 flex flex-col items-center justify-center hidden md:flex"
                aria-label={t('nav.forYouAlt')}
                onClick={() => push('/for-you')}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={ASSETS.forYou} alt="" className="w-6 h-6" />
                <div className="hidden xl:block text-sm font-normal">{t('nav.forYouAlt')}</div>
              </button>
              <button
                type="button"
                className="text-white hover:text-gray-300 flex flex-col items-center justify-center hidden md:flex"
                aria-label={t('navigation.rewards')}
                onClick={() => guardedPush('/rewards')}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={ASSETS.rewards} alt="" className="w-6 h-6" />
                <div className="hidden xl:block text-sm font-normal">{t('navigation.rewards')}</div>
              </button>
              <button
                type="button"
                className="text-white hover:text-gray-300 flex flex-col items-center justify-center "
                aria-label={t('navigation.filter')}
                onClick={() => setFilterOpen(true)}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={ASSETS.filter} alt="" className="w-6 h-6" />
                <div className="hidden xl:block text-sm font-normal">{t('navigation.filter')}</div>
              </button>
              <HistoryPanel />
              <LanguageSwitcher className="shrink-0" />
              <div className="relative hidden md:block">
                <button type="button" onClick={() => push('/account')} aria-label={t('auth.profile')}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={ASSETS.profileImage}
                    alt=""
                    width="36"
                    height="36"
                    className="rounded-full cursor-pointer object-cover"
                  />
                </button>
              </div>
            </>
          ) : (
            <>
          {/* 线上实测（2026-11-14）：点击消息入口直接进入 /messages（未登录也直接跳转，不弹登录框） */}
          <button
            type="button"
            className="relative text-white hover:text-gray-300 flex flex-col items-center justify-center min-h-11 min-w-11 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ff3f60] transition duration-150 ease-out"
            aria-label={
              unread > 0
                ? t('messages.unreadAria', { count: unread })
                : t('navigation.messages')
            }
            onClick={() => push('/messages')}
          >
            <span className="relative inline-flex">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={ASSETS.message} alt="" className="w-6 h-6" />
              {unread > 0 && (
                <span
                  className="absolute -top-1.5 -right-2 min-w-[16px] h-4 px-1 rounded-full bg-[#ff3f60] text-[10px] leading-4 font-bold text-white text-center tabular-nums"
                  aria-hidden="true"
                >
                  {unread > 99 ? '99+' : unread}
                </span>
              )}
            </span>
            <span className="hidden xl:block text-sm font-normal">{t('navigation.messages')}</span>
          </button>

          <SearchBox />

          <div className="md:hidden">
            <CoinPill />
          </div>

          <DownloadButton />

          {!isAccountRoute && (
            <button
              type="button"
              className="text-white hover:text-gray-300 flex flex-col items-center justify-center"
              aria-label={t('navigation.filter')}
              onClick={() => setFilterOpen(true)}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={ASSETS.filter} alt="" className="w-6 h-6" />
            </button>
          )}

          {!isAccountRoute && <HistoryPanel />}

          <LanguageSwitcher className="shrink-0" />

          <div className="hidden md:flex items-center gap-2 shrink-0">
            <Link href="/account/vip" className="mobile-nav-pill is-vip">
              <CrownIcon />
              {t('navigation.vip')}
            </Link>
            <CoinPill />
          </div>

          {!isAccountRoute && (
            <div
              className="relative hidden md:block"
              onMouseEnter={() => setProfileOpen(true)}
              onMouseLeave={() => setProfileOpen(false)}
            >
              <button type="button" onClick={() => push('/account')} aria-label={t('auth.profile')}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={ASSETS.profileImage}
                  alt=""
                  width="36"
                  height="36"
                  className="rounded-full cursor-pointer object-cover"
                />
              </button>
              {profileOpen && (
                <div className="absolute right-[-40px] top-8 p-2 w-[350px] z-50">
                  <ProfilePopover onClose={() => setProfileOpen(false)} />
                </div>
              )}
            </div>
          )}
            </>
          )}
        </div>
      </div>

      {isAllMovies ? (
        <div className="md:hidden relative flex z-[80] justify-center gap-7 mt-0 px-[2vw] font-normal site-header-mobile-tabs">
          {allMoviesTabs}
        </div>
      ) : (
        showMobileTabs && (
          <nav className="md:hidden relative z-[80] mt-1 px-[2vw] site-header-mobile-tabs">
            <div className="flex items-center overflow-x-auto no-scrollbar pb-1">
              {mobilePills}
              <Link href="/account/vip" className="mobile-nav-pill is-vip">
                <CrownIcon />
                {t('navigation.vip')}
              </Link>
            </div>
          </nav>
        )
      )}

      <FilterModal isOpen={filterOpen} onClose={() => setFilterOpen(false)} />
    </header>
  );
}
