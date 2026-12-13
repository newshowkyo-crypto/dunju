import { useState, useEffect } from 'react';
import { i18n } from './i18n';

// 后台语言状态：默认 zh，持久化到 localStorage.admin_lang
export default function useLang(initial = 'zh') {
  const [lang, setLangState] = useState(initial);
  useEffect(() => {
    const saved = localStorage.getItem('admin_lang');
    if (Object.hasOwn(i18n, saved)) setLangState(saved);
  }, []);
  useEffect(() => {
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en-US';
  }, [lang]);
  const setLang = (l) => {
    setLangState(l);
    localStorage.setItem('admin_lang', l);
  };
  return [lang, setLang];
}
