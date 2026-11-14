import '../styles/globals.css';
import { AppProvider } from '../lib/store';
import { UIProvider } from '../lib/ui';
import Layout from '../components/Layout';

// 复刻原版 _app：Q(初始化) + W(注销框) + Z(登录框) + V(站点外壳)
// 原版通过页面组件的静态属性 noLayout 控制是否套外壳
export default function App({ Component, pageProps }) {
  const noLayout = Component.noLayout;
  return (
    <AppProvider>
      <UIProvider>
        {noLayout ? (
          <Component {...pageProps} />
        ) : (
          <Layout>
            <Component {...pageProps} />
          </Layout>
        )}
      </UIProvider>
    </AppProvider>
  );
}
