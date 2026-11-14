import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import { t as translate, LANGS, DEFAULT_LANG, getLangMeta, getLangDir } from './i18n';
import { api, getToken, setToken, clearAuth, getCachedUser, fetchProfile, fetchSettings } from './api';
import { writeSiteBrand } from './brand';

const AppCtx = createContext(null);

export function useApp() {
  return useContext(AppCtx);
}

export function AppProvider({ children }) {
  const [lang, setLangState] = useState(DEFAULT_LANG);
  // 首帧一律为未登录：服务端渲染与客户端 hydration 必须一致，
  // 否则 user 相关文本（金币、用户名等）会触发 React hydration 不匹配。
  // 登录态在挂载后的 effect 里恢复（先读本地缓存，再用接口校正）。
  const [user, setUser] = useState(null);
  const [settings, setSettings] = useState(null);
  const [toast, setToast] = useState(null);
  // 首帧渲染与服务端一致（登录态尚未恢复），挂载后再展示需要登录的内容，避免 hydration 不匹配
  const [mounted, setMounted] = useState(false);
  const toastTimer = useRef(null);

  const t = useCallback((key, vars) => translate(lang, key, vars), [lang]);

  const setLang = useCallback((code) => {
    setLangState(code);
    if (typeof window !== 'undefined') localStorage.setItem('app_lang', code);
    const meta = getLangMeta(code);
    if (typeof document !== 'undefined') {
      document.documentElement.lang = code;
      document.documentElement.dir = getLangDir(code);
      document.title = meta.name + ' · LumeDrama';
    }
  }, []);

  const showToast = useCallback((message, type = 'success') => {
    setToast({ message, type });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2600);
  }, []);

  // 初始化语言 + 登录态
  useEffect(() => {
    const saved = localStorage.getItem('app_lang');
    if (saved && LANGS.some((l) => l.code === saved)) {
      setLangState(saved);
      document.documentElement.lang = saved;
      document.documentElement.dir = getLangDir(saved);
    } else if (typeof navigator !== 'undefined') {
      const nav = (navigator.language || 'en').slice(0, 2).toLowerCase();
      const match = LANGS.find((l) => l.code === nav || l.code.startsWith(nav));
      if (match) {
        setLangState(match.code);
        document.documentElement.lang = match.code;
        document.documentElement.dir = getLangDir(match.code);
      }
    }
    if (getToken()) {
      // 先用本地缓存恢复登录态（首帧后即可交互），再用接口数据校正
      const cached = getCachedUser();
      if (cached) setUser(cached);
      fetchProfile().then((res) => {
        if (res && res.status && res.data) setUser(res.data);
      });
    }
    fetchSettings().then((res) => {
      if (res && res.status && res.setting) {
        setSettings(res.setting);
        // 复刻原版模块 3746 的 q()：把整份品牌写入 localStorage 的 siteBrand，
        // 站头/页脚在 settings 尚未加载完成时用它兜底（与原版一致）
        writeSiteBrand(res.setting);
      }
    });
    setMounted(true);
  }, []);

  const logout = useCallback(() => {
    clearAuth();
    setUser(null);
  }, []);

  const value = {
    lang,
    setLang,
    t,
    user,
    setUser,
    isAuth: !!user,
    isAnonymous: !!(user && (user.isAnonymouse || user.loginType === 3)),
    settings,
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
