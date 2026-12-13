import Head from 'next/head';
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
  indexable = true,
  siteName = SITE_NAME,
  type = 'website',
}) {
  const fullTitle = title ? `${title} - ${siteName}` : siteName;
  return (
    <Head>
      <title>{fullTitle}</title>
      {description ? <meta name="description" content={description} /> : null}
      {canonical ? <link rel="canonical" href={canonical} /> : null}
      {alternates.map((alt) => (
        <link
          key={alt.hreflang}
          rel="alternate"
          // HTML 属性名统一小写输出，保证抓取端按 hreflang 精确匹配
          hreflang={alt.hreflang}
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
