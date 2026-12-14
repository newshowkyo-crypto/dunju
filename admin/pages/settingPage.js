import { useEffect } from 'react';
import { useRouter } from 'next/router';
import Layout from '../components/Layout';
import { i18n, uiText } from '../lib/i18n';
import useLang from '../lib/useLang';

// 旧版 /settingPage 曾是空壳页（仅 5 个无内容 tab）；现设置已统一到 /setting。
// 保留该路由作为兼容跳转，避免历史书签或外部直链落到死页面。
export default function SettingPage() {
  const router = useRouter();
  const [lang, setLang] = useLang('zh');
  const t = i18n[lang];

  useEffect(() => {
    router.replace('/setting');
  }, [router]);

  return (
    <Layout t={t} lang={lang} setLang={setLang}>
      <div className="userPage">
        <div className="p-4 text-secondary">{uiText(lang, '正在跳转…', 'Redirecting…')}</div>
      </div>
    </Layout>
  );
}
