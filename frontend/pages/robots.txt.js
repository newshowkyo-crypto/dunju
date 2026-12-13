import { resolvePublishPolicy, buildRobotsTxt } from '../lib/site-meta';

// L40：robots.txt。本机 / 私网预发布一律 Disallow，避免被抓取；
// 正式域名放行并声明 sitemap。
export default function RobotsPage() {
  return null;
}

export async function getServerSideProps(context) {
  const { req, res } = context;
  const { siteUrl, indexable } = resolvePublishPolicy({ req });
  const body = buildRobotsTxt({ siteUrl, indexable });

  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.write(body);
  res.end();
  return { props: {} };
}
