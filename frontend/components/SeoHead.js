import Head from 'next/head';
import { useRouter } from 'next/router';
import { useApp } from '../lib/store';
import { useSiteBrand } from '../lib/brand';
import { SITE_NAME } from '../lib/site-meta';

/**
 * L40：SSR 元数据（title / description / canonical / hreflang / OG / robots）。
 * 直接渲染进服务端 HTML，保证「不执行 JS 的抓取请求」也能拿到完整元数据。
 */
export default function SeoHead({
  title,
  description = '',
  canonical,
  alternates = [],
  image = '',
  indexable = false,
  siteName: initialName,
  type = 'website',
}) {
  const { t, settings } = useApp();
  const { name } = useSiteBrand(settings);
  const siteName = name || initialName || t('appName') || SITE_NAME;
  const fullTitle = title && title !== siteName ? `${title} - ${siteName}` : siteName;
  return (
    <Head>
      <title>{fullTitle}</title>
      {description ? <meta name="description" content={description} /> : null}
      {canonical ? <link rel="canonical" href={canonical} /> : null}
      {alternates.map((alt) => (
        <link
          key={alt.hreflang}
          rel="alternate"
          hrefLang={alt.hreflang}
          href={alt.href}
        />
      ))}
      <meta name="robots" content={indexable ? 'index,follow' : 'noindex,nofollow'} />
      <meta property="og:site_name" content={siteName} />
      <meta property="og:type" content={type} />
      <meta property="og:title" content={fullTitle} />
      {description ? <meta property="og:description" content={description} /> : null}
      {canonical ? <meta property="og:url" content={canonical} /> : null}
      {image ? <meta property="og:image" content={image} /> : null}
      <meta name="twitter:card" content={image ? 'summary_large_image' : 'summary'} />
      <meta name="twitter:title" content={fullTitle} />
      {description ? <meta name="twitter:description" content={description} /> : null}
      {image ? <meta name="twitter:image" content={image} /> : null}
    </Head>
  );
}


const titles = {
  '/account': 'auth.profile', '/account/profile': 'auth.profile', '/account/settings': 'account.settings',
  '/account/delete': 'settings.deleteAccount', '/account/wallet': 'dashboard.wallet',
  '/account/history': 'dashboard.transactionHistory', '/account/vip': 'vip.pageTitle',
  '/dashboard': 'dashboard.subtitle', '/my-list': 'dashboard.myList', '/messages': 'messages.title',
  '/watch': 'navigation.series', '/shopping': 'shopping.pageTitle', '/for-you': 'forYou.title', '/filter': 'filter.discoverTitle',
  '/genres': 'navigation.genre', '/movie-genres/[slug]': 'navigation.genre',
  '/new': 'nav.newHot', '/ranking': 'navigation.ranking', '/search': 'navigation.search',
  '/rewards': 'rewards.title', '/share': 'share.title', '/mobile': 'navigation.download',
  '/terms-of-service': 'settings.termsOfService', '/404': 'common.notFoundTitle',
};

// Only publicly listed catalog pages receive index permission from server props.
export function RouteHead() {
  const { pathname } = useRouter();
  const { t, settings } = useApp();
  const { name } = useSiteBrand(settings);
  if (['/', '/series/[id]', '/episodes/[slug]'].includes(pathname)) return null;
  const key = titles[pathname];
  return <Head>
    {key && <title>{t(key) + ' · ' + (name || t('appName'))}</title>}
    <meta name="robots" content="noindex,nofollow" />
  </Head>;
}
