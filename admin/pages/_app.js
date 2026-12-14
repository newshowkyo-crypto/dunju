import Head from 'next/head';
import 'bootstrap/dist/css/bootstrap.min.css';
import 'bootstrap-icons/font/bootstrap-icons.css';
import 'bootstrap4-toggle/css/bootstrap4-toggle.min.css';
import 'react-toastify/dist/ReactToastify.css';
// 原版后台样式表（采集自原版，含侧边栏/导航/表格/弹窗/登录页等全部规则）
import '../styles/orig-admin.css';
import '../styles/globals.css';
import '../styles/operations.css';
import AuthCheck from '../components/AuthCheck';
import { LanguageProvider } from '../lib/useLang';

export default function App({ Component, pageProps }) {
  return (
    <>
      <Head>
        <title>LumeDrama</title>
        <meta name="robots" content="noindex,nofollow" />
      </Head>
      <LanguageProvider>
        <AuthCheck>
          <Component {...pageProps} />
        </AuthCheck>
      </LanguageProvider>
    </>
  );
}
