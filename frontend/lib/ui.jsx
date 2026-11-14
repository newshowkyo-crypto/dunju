import React, { createContext, useContext, useState, useCallback, useEffect } from 'react';
import LoginModal from '../components/LoginModal';
import LogoutDialog from '../components/LogoutDialog';

const UIContext = createContext(null);

// 复刻原版模块 6628：matchMedia 订阅（顶栏用于区分桌面/移动端交互）
export function useMediaQuery(query) {
  const [matches, setMatches] = useState(false);
  useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    onChange();
    if (mql.addEventListener) mql.addEventListener('change', onChange);
    else mql.addListener(onChange);
    return () => {
      if (mql.removeEventListener) mql.removeEventListener('change', onChange);
      else mql.removeListener(onChange);
    };
  }, [query]);
  return matches;
}

// 全局弹层（登录框 / 注销确认框），对应原版 _app 中挂载的 W / Z 组件
export function UIProvider({ children }) {
  const [loginOpen, setLoginOpen] = useState(false);
  const [loginRedirect, setLoginRedirect] = useState('/');
  const [logoutOpen, setLogoutOpen] = useState(false);

  const openLogin = useCallback((redirectPath = '/') => {
    setLoginRedirect(redirectPath || '/');
    setLoginOpen(true);
  }, []);
  const closeLogin = useCallback(() => setLoginOpen(false), []);
  const openLogout = useCallback(() => setLogoutOpen(true), []);
  const closeLogout = useCallback(() => setLogoutOpen(false), []);

  return (
    <UIContext.Provider value={{ openLogin, closeLogin, openLogout, closeLogout }}>
      {children}
      <LoginModal open={loginOpen} redirectPath={loginRedirect} onClose={closeLogin} />
      <LogoutDialog open={logoutOpen} onClose={closeLogout} />
    </UIContext.Provider>
  );
}

export function useUI() {
  const ctx = useContext(UIContext);
  if (!ctx) throw new Error('useUI must be used within UIProvider');
  return ctx;
}
