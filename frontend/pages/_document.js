import { Html, Head, Main, NextScript } from 'next/document';
import { normalizeLocale, getDefaultLocale, getLangDir, getLangCode, FALLBACK_CODE } from '../lib/locale';
import catalog from '../lib/i18nData.json';

// L33：SSR 的 <html> 语言/方向跟随当前路由 locale（地区 URL 直接命中）。
export default function Document({ locale }) {
  const tag = normalizeLocale(locale) || getDefaultLocale();
  const code = getLangCode(tag);
  const messages = JSON.stringify({ [code]: catalog[code], [FALLBACK_CODE]: catalog[FALLBACK_CODE] })
    .replace(/</g, '\\u003c');
  return (
    <Html lang={tag} dir={getLangDir(tag)} className="scroll-smooth main-scrollbar">
      <Head>
        {/* 后台/隐藏页面不会触发原生 rAF 与 requestIdleCallback，
            会让 Next.js 的开发引导流程一直等待、客户端永远不水合。
            这里在隐藏状态下用 setTimeout 兜底，保证页面仍可正常渲染。 */}
        <script
          dangerouslySetInnerHTML={{
            __html: `if(document.visibilityState==='hidden'){window.requestIdleCallback=function(cb){return setTimeout(function(){cb({didTimeout:false,timeRemaining:function(){return 50;}});},1);};window.cancelIdleCallback=function(id){clearTimeout(id);};window.requestAnimationFrame=function(cb){return setTimeout(function(){cb(Date.now());},16);};window.cancelAnimationFrame=function(id){clearTimeout(id);};}`,
          }}
        />
        <link rel="icon" href="/assets/brand/lume.svg" type="image/svg+xml" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
      </Head>
      <body className="antialiased bg-surface">
        <Main />
        <script id="site-messages" type="application/json" dangerouslySetInnerHTML={{ __html: messages }} />
        <NextScript />
      </body>
    </Html>
  );
}
