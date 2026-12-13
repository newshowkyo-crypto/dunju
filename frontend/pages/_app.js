import '../styles/globals.css';
import { useEffect } from 'react';
import { AppProvider } from '../lib/store';
import { UIProvider } from '../lib/ui';
import { CollectionProvider } from '../lib/collection';
import { useCatalogReturn } from '../lib/catalogReturn';
import Layout from '../components/Layout';
// L46：归因事件统一入口（仅客户端执行，未授权分析用途时不上报）
import { initAnalytics } from '../lib/analytics';

// 复刻原版 _app：Q(初始化) + W(注销框) + Z(登录框) + V(站点外壳)
// 原版通过页面组件的静态属性 noLayout 控制是否套外壳
export default function App({ Component, pageProps }) {
  const noLayout = Component.noLayout;
  useCatalogReturn();

  useEffect(() => {
    initAnalytics();
  }, []);

  return (
    <AppProvider>
      <UIProvider>
        <CollectionProvider>
          {noLayout ? (
            <Component {...pageProps} />
          ) : (
            <Layout>
              <Component {...pageProps} />
            </Layout>
          )}
        </CollectionProvider>
      </UIProvider>
    </AppProvider>
  );
}
