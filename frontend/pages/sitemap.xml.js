import {
  resolveSiteUrl,
  buildSitemapXml,
} from '../lib/site-meta';
import { fetchServerJson } from '../lib/server-fetch';

// L40：站点地图（文本直出，仅含允许公开的剧集）。
// 数据源 publicCatalog 已排除未发布 / 已撤下 / 已停用 / 限地区剧集。
export default function SitemapXmlPage() {
  return null;
}

// L73：单页上限 1000，超出需分页取全量；sitemap 协议硬上限 50000 条。
const PAGE_SIZE = 1000;
const MAX_URLS = 50000;

export async function getServerSideProps(context) {
  const { req, res } = context;
  const siteUrl = resolveSiteUrl({ req });

  const rows = [];
  let offset = 0;
  for (;;) {
    const catalog = await fetchServerJson(
      `/api/client/movieSeries/publicCatalog?limit=${PAGE_SIZE}&offset=${offset}`,
      { locale: 'zh-CN', req }
    );
    // L73：取数故障不得输出「成功的空地图」——直接 503，等恢复后重新抓取。
    if (!catalog || catalog.status !== true || !Array.isArray(catalog.data)) {
      res.statusCode = 503;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('Service Unavailable');
      return { props: {} };
    }
    rows.push(...catalog.data);
    if (catalog.data.length < PAGE_SIZE || rows.length >= MAX_URLS) break;
    offset += catalog.data.length;
  }

  const xml = buildSitemapXml(
    siteUrl,
    rows.map((row) => ({
      path: row.path,
      lastModified: row.lastModified,
      languages: row.languages,
    }))
  );

  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.write(xml);
  res.end();
  return { props: {} };
}
