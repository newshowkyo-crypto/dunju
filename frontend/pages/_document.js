import { Html, Head, Main, NextScript } from 'next/document';
import { normalizeLocale, getDefaultLocale, getLangDir } from '../lib/locale';

// L33：SSR 的 <html> 语言/方向跟随当前路由 locale（地区 URL 直接命中）。
export default function Document({ locale }) {
  const tag = normalizeLocale(locale) || getDefaultLocale();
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
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        {/* 与原版完全一致：Noto Sans 仅 400/700 两个字重（450/650 会落到 400 字面），
            另加载 Noto Serif SC 900。复刻版原先多要了 500，导致 450 落到 500 字面、
            拉丁文字宽度与原版差 0.3px 且抗锯齿不同。 */}
        <link
          href="https://fonts.googleapis.com/css2?family=Noto+Sans:wght@400;700&family=Noto+Serif+SC:wght@900&display=swap"
          rel="stylesheet"
        />
        <link rel="icon" href="/favicon.png" type="image/png" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
      </Head>
      <body className="antialiased bg-surface">
        <Main />
        <NextScript />
      </body>
    </Html>
  );
}
