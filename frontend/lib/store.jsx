import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import { useRouter } from 'next/router';
import { t as translate, DEFAULT_LANG, ensureLanguage, getLangDir } from './i18n';
import {
  DEFAULT_LOCALE,
  LOCALE_COOKIE,
  LOCALE_STORAGE_KEY,
  normalizeLocale,
  getLangCode,
  getTagForCode,
  resolveInitialLocale,
} from './locale';
import { api, getToken, persistAuth, clearAuth, getCachedUser, fetchProfile, fetchSettings, logoutUser } from './api';
import { writeSiteBrand } from './brand';

const AppCtx = createContext(null);

export function useApp() {
  return useContext(AppCtx);
}

function readCookie(name) {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
  return match ? decodeURIComponent(match[1]) : null;
}

function persistLocale(tag) {
  try {
    localStorage.setItem(LOCALE_STORAGE_KEY, tag);
  } catch (e) {
    /* 隐私模式等场景下写入失败不阻断 */
  }
  if (typeof document !== 'undefined') {
    document.cookie = `${LOCALE_COOKIE}=${encodeURIComponent(tag)}; Path=/; Max-Age=${60 * 60 * 24 * 365}; SameSite=Lax`;
  }
}

// L33：显式 URL 前缀才算「URL 语言」；无前缀的默认 URL 不算，留给手选/浏览器回退。
// 注意：Next 在 hydration 时会把 locale 从 router.asPath 中剥离，
// 因此这里以 window.location.pathname 判定真实前缀（effect 只在客户端执行）。
function hasExplicitLocalePath(router) {
  const locale = router.locale;
  if (!locale) return false;
  const defaultLocale = router.defaultLocale || DEFAULT_LOCALE;
  if (locale !== defaultLocale) return true;
  if (typeof window === 'undefined') return false;
  return new RegExp(`^/${defaultLocale}(?=/|$)`).test(window.location.pathname);
}

export function AppProvider({ children }) {
  const router = useRouter();
  // 首帧语言跟随服务端路由 locale：地区 URL 直接 SSR 成对应语言，
  // 默认（无前缀）URL 为 defaultLocale，与既有 hydration 行为一致。
  const [lang, setLangState] = useState(() => getLangCode(router.locale || DEFAULT_LOCALE));
  // locale 由 lang（内部代码）唯一推导：标准区域标签与内部代码一一对应，
  // 这样 localStorage 旧值（zht）与新值（zh-Hant）都能归一到同一目录项。
  const locale = getTagForCode(lang);
  // 首帧一律为未登录：服务端渲染与客户端 hydration 必须一致，
  // 否则 user 相关文本（金币、用户名等）会触发 React hydration 不匹配。
  // 登录态在挂载后的 effect 里恢复（先读本地缓存，再用接口校正）。
  const [user, setUserState] = useState(null);
  // 同一账号也可能重新登录。只在令牌变化时重置会话内表单，不因刷新资料丢失草稿。
  const sessionToken = useRef('');
  const [sessionRevision, setSessionRevision] = useState(0);
  // 登录恢复期间，查单、资料修改等可能已经写入更新的用户数据。
  const userRevision = useRef(0);
  const setUser = useCallback((next) => {
    const token = getToken();
    if (token !== sessionToken.current) {
      sessionToken.current = token;
      setSessionRevision((value) => value + 1);
    }
    userRevision.current++;
    setUserState(next);
  }, []);
  const [settings, setSettings] = useState(null);
  const [settingsFailed, setSettingsFailed] = useState(false);
  const reloadSettings = useCallback(async () => {
    setSettingsFailed(false);
    try {
      const res = await fetchSettings();
      if (!res?.status || !res.setting) throw Error();
      setSettings(res.setting);
      writeSiteBrand(res.setting);
    } catch {
      setSettingsFailed(true);
    }
  }, []);
  const [toast, setToast] = useState(null);
  // 首帧渲染与服务端一致（登录态尚未恢复），挂载后再展示需要登录的内容，避免 hydration 不匹配
  const [mounted, setMounted] = useState(false);
  // 语言解析完成后才允许自动改路由，避免首帧把用户正在访问的地区 URL 推回默认语言
  const [localeReady, setLocaleReady] = useState(false);
  const toastTimer = useRef(null);

  const t = useCallback((key, vars) => translate(lang, key, vars), [lang]);

  const showToast = useCallback((message, type = 'success') => {
    setToast({ message, type });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2600);
  }, []);

  const languageRequest = useRef(0);
  const setLang = useCallback(async (input) => {
    const request = ++languageRequest.current;
    const tag = normalizeLocale(input) || DEFAULT_LOCALE;
    const code = getLangCode(tag);
    try {
      await ensureLanguage(code);
    } catch {
      if (request === languageRequest.current) showToast(t('content.loadFailed'), 'error');
      return;
    }
    if (request !== languageRequest.current) return;
    setLangState(code);
    persistLocale(tag);
    if (typeof document !== 'undefined') {
      document.documentElement.lang = tag;
      document.documentElement.dir = getLangDir(tag);
    }
  }, [showToast, t]);

  // 初始化语言 + 登录态
  useEffect(() => {
    const rawStored =
      (() => {
        try {
          return localStorage.getItem(LOCALE_STORAGE_KEY);
        } catch (e) {
          return null;
        }
      })() || readCookie(LOCALE_COOKIE);
    const resolved = resolveInitialLocale({
      urlLocale: hasExplicitLocalePath(router) ? router.locale : null,
      storedLocale: rawStored,
      acceptLanguage: typeof navigator !== 'undefined' ? navigator.language : undefined,
    });
    setLang(resolved.locale).then(() => setLocaleReady(true));
    const restore = () => {
      const session = getToken();
      setUser(session ? getCachedUser() : null);
      if (!session) return;
      const revision = userRevision.current;
      const current = () => session === getToken() && revision === userRevision.current;
      fetchProfile().then((res) => {
        if (!current() || !res?.status || !res.data) return;
        persistAuth(res.data);
        setUser(res.data);
      }).catch(() => {
        if (current()) showToast(translate(resolved.locale, 'content.loadFailed'), 'error');
      });
    };
    const storage = (e) => { if (e.key === 'user_token' || e.key === null) restore(); };
    const expired = () => {
      setUser(null);
      showToast(translate(getLangCode(document.documentElement.lang), 'auth.expired'), 'error');
    };
    window.addEventListener('storage', storage);
    window.addEventListener('client-session-expired', expired);
    restore();
    reloadSettings();
    setMounted(true);
    return () => {
      window.removeEventListener('storage', storage);
      window.removeEventListener('client-session-expired', expired);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // L33：语言就绪后把 URL 同步到当前语言（可分享链接）。
  // 显式地区 URL 已经命中时 router.locale === locale，不会产生跳转。
  useEffect(() => {
    if (!localeReady || !mounted || !router.isReady) return;
    const current = router.locale || DEFAULT_LOCALE;
    if (current === locale) return;
    router.replace(router.asPath, router.asPath, { locale });
  }, [localeReady, mounted, locale, router]);

  const logout = useCallback(() => {
    // Capture the current authorization header before discarding local state.
    const revoke = getToken() ? logoutUser() : null;
    clearAuth();
    setUser(null);
    revoke?.then((res) => {
      if (!res?.status && !getToken()) showToast(t('auth.localOnly'), 'error');
    }).catch(() => { if (!getToken()) showToast(t('auth.localOnly'), 'error'); });
  }, [setUser, showToast, t]);

  const value = {
    lang,
    locale,
    setLang,
    t,
    user,
    setUser,
    sessionRevision,
    isAuth: !!user,
    isAnonymous: !!(user && (user.isAnonymouse || user.loginType === 3)),
    settings,
    settingsFailed,
    reloadSettings,
    toast,
    showToast,
    logout,
    mounted,
    api,
  };

  return (
    <AppCtx.Provider value={value}>
      {children}
      {toast && (
        <div className="LumeDrama-toast-root">
          <div
            className={`LumeDrama-toast LumeDrama-toast--visible ${
              toast.type === 'error' ? 'LumeDrama-toast--error' : 'LumeDrama-toast--success'
            }`}
          >
            {toast.message}
          </div>
        </div>
      )}
    </AppCtx.Provider>
  );
}
