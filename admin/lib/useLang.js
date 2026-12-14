import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { loadLanguage, operatorLocale, uiText } from './i18n';

const Language = createContext(null);

export function LanguageProvider({ children }) {
  const [lang, setCurrent] = useState('zh');
  const [restoring, setRestoring] = useState(false);
  const [failed, setFailed] = useState(null);
  const latest = useRef(0);
  const select = useCallback(async (code) => {
    const request = ++latest.current;
    setFailed(null);
    try {
      if (!await loadLanguage(code) || request !== latest.current) return;
    } catch {
      if (request === latest.current) setFailed(code);
      return;
    }
    setCurrent(code);
    try { localStorage.setItem('admin_lang', code); } catch { /* Session only. */ }
  }, []);
  useEffect(() => {
    try {
      const saved = localStorage.getItem('admin_lang');
      if (saved && saved !== 'zh') {
        setRestoring(true);
        select(saved).finally(() => setRestoring(false));
      }
    } catch { /* Storage disabled. */ }
  }, [select]);
  useEffect(() => {
    document.documentElement.lang = operatorLocale(lang);
  }, [lang]);
  return <Language.Provider value={[lang, select, restoring]}>
    {failed && <div className="alert alert-warning mb-0" role="alert">
      {uiText(lang, '语言包加载失败', 'Language could not be loaded')}{' '}
      <button type="button" className="btn btn-outline-dark" onClick={() => select(failed)}>
        {uiText(lang, '重试', 'Retry')}
      </button>
    </div>}
    {children}
  </Language.Provider>;
}

export default function useLang() {
  return useContext(Language);
}
