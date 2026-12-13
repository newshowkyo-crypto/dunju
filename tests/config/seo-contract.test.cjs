'use strict';

/**
 * L40 SEO 契约（V40）。
 *
 * 运行：node --test tests/config/
 * 覆盖前端 lib/site-meta.js 的纯逻辑：站点 URL / 索引策略 / canonical /
 * hreflang 互链 / sitemap XML / robots.txt。
 * SSR HTML 的落地效果由真机 curl 抽检（evidence/V40-live.log）负责。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const meta = require(path.join(ROOT, 'frontend', 'lib', 'site-meta.js'));
const locale = require(path.join(ROOT, 'frontend', 'lib', 'locale.js'));

test('resolveSiteUrl：NEXT_PUBLIC_SITE_URL 优先，否则按请求头推导并去掉尾斜杠', () => {
  assert.equal(
    meta.resolveSiteUrl({ env: { NEXT_PUBLIC_SITE_URL: 'https://lumedrama.com/' }, req: null }),
    'https://lumedrama.com'
  );
  assert.equal(
    meta.resolveSiteUrl({
      env: {},
      req: { headers: { host: 'example.com', 'x-forwarded-proto': 'https' } },
    }),
    'https://example.com'
  );
  assert.equal(
    meta.resolveSiteUrl({ env: {}, req: { headers: { host: 'example.com' } } }),
    'http://example.com'
  );
});

test('isIndexableSite：本机/私网一律不可索引，公网域名可索引', () => {
  assert.equal(meta.isIndexableSite('https://lumedrama.com'), true);
  assert.equal(meta.isIndexableSite('https://staging.lumedrama.com'), true);
  for (const url of [
    'http://127.0.0.1:3000',
    'http://localhost:3000',
    'http://[::1]:3000',
    'http://0.0.0.0:3000',
    'http://10.1.2.3',
    'http://192.168.1.10',
    'http://172.16.5.5',
    'http://172.31.255.255',
  ]) {
    assert.equal(meta.isIndexableSite(url), false, `${url} 应判为不可索引`);
  }
});

test('localePathPrefix：默认语言无前缀，其余为标准标签前缀', () => {
  assert.equal(meta.localePathPrefix(locale.getDefaultLocale()), '');
  assert.equal(meta.localePathPrefix('es-MX'), '/es-MX');
  assert.equal(meta.localePathPrefix('zh-Hant'), '/zh-Hant');
});

test('buildCanonical：绝对地址且带当前语言前缀', () => {
  assert.equal(
    meta.buildCanonical('https://lumedrama.com', 'zh-CN', '/series/abc'),
    'https://lumedrama.com/series/abc'
  );
  assert.equal(
    meta.buildCanonical('https://lumedrama.com/', 'es-MX', '/episodes/x'),
    'https://lumedrama.com/es-MX/episodes/x'
  );
});

test('buildHreflangAlternates：覆盖全部语言、指向各自前缀，并含 x-default', () => {
  const alternates = meta.buildHreflangAlternates('https://lumedrama.com', 'es-MX', '/series/abc');
  const langs = new Set(alternates.map((a) => a.hreflang));
  for (const tag of locale.getLocales()) {
    assert.ok(langs.has(tag), `缺少 hreflang ${tag}`);
  }
  assert.ok(langs.has('x-default'));
  const es = alternates.find((a) => a.hreflang === 'es-MX');
  assert.equal(es.href, 'https://lumedrama.com/es-MX/series/abc');
  const def = alternates.find((a) => a.hreflang === 'x-default');
  assert.equal(def.href, 'https://lumedrama.com/series/abc');
});

test('regionFromLocale：取两字母末子标签，单段标签返回 null', () => {
  assert.equal(meta.regionFromLocale('es-MX'), 'mx');
  assert.equal(meta.regionFromLocale('pt-BR'), 'br');
  assert.equal(meta.regionFromLocale('ar-SA'), 'sa');
  assert.equal(meta.regionFromLocale('zh-CN'), 'cn');
  // 'en' 是受支持别名，归一化为 en-US 后推导为 us；完全不支持的标签才返回 null
  assert.equal(meta.regionFromLocale('en'), 'us');
  assert.equal(meta.regionFromLocale('xx-YY'), null);
});

test('escapeXml 转义五种危险字符', () => {
  assert.equal(meta.escapeXml(`<a href="x">&'</a>`), '&lt;a href=&quot;x&quot;&gt;&amp;&apos;&lt;/a&gt;');
});

test('buildSitemapXml：只输出合法条目并对路径做 XML 转义', () => {
  const xml = meta.buildSitemapXml('https://lumedrama.com', [
    { path: '/series/abc?a=1&b=2', lastModified: '2026-11-01T00:00:00.000Z' },
  ]);
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(xml, /<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9"/);
  assert.ok(xml.includes('<loc>https://lumedrama.com/series/abc?a=1&amp;b=2</loc>'));
  assert.ok(xml.includes('<lastmod>2026-11-01T00:00:00.000Z</lastmod>'));
  // 无 lastModified 时不应出现空标签
  const bare = meta.buildSitemapXml('https://lumedrama.com', [{ path: '/' }]);
  assert.ok(!bare.includes('<lastmod></lastmod>'));
});

test('buildRobotsTxt：预发布/本机拒绝抓取，正式域名放行并声明 sitemap', () => {
  const off = meta.buildRobotsTxt({ siteUrl: 'http://127.0.0.1:3000', indexable: false });
  assert.match(off, /User-agent: \*/);
  assert.match(off, /Disallow: \//);
  assert.ok(!off.includes('Sitemap:'), '不可索引站点不应声明 sitemap');
  const on = meta.buildRobotsTxt({ siteUrl: 'https://lumedrama.com', indexable: true });
  assert.match(on, /Allow: \//);
  assert.ok(on.includes('Sitemap: https://lumedrama.com/sitemap.xml'));
});

// ===== L72：显式发布策略（批准域名才索引，预发布/异常配置默认 noindex） =====

test('L72 resolvePublishPolicy：未配置站点地址时按请求头推导但一律不可索引', () => {
  const policy = meta.resolvePublishPolicy({
    env: { NEXT_PUBLIC_SITE_URL: '', SITE_INDEX_ALLOWLIST: 'lumedrama.com' },
    req: { headers: { host: 'public.example.net', 'x-forwarded-proto': 'https' } },
  });
  assert.equal(policy.siteUrl, 'https://public.example.net');
  assert.equal(policy.indexable, false, '仅靠请求头推导的公网主机不得开启索引');
});

test('L72 resolvePublishPolicy：预发布公网域名默认 noindex', () => {
  const policy = meta.resolvePublishPolicy({
    env: {
      NEXT_PUBLIC_SITE_URL: 'https://staging.lumedrama.com',
      SITE_INDEX_ALLOWLIST: '',
    },
    req: null,
  });
  assert.equal(policy.siteUrl, 'https://staging.lumedrama.com');
  assert.equal(policy.indexable, false);
});

test('L72 resolvePublishPolicy：批准域名白名单精确匹配后才可索引', () => {
  const ok = meta.resolvePublishPolicy({
    env: {
      NEXT_PUBLIC_SITE_URL: 'https://www.lumedrama.com/',
      SITE_INDEX_ALLOWLIST: 'www.lumedrama.com, lumedrama.com',
    },
    req: null,
  });
  assert.equal(ok.indexable, true);
  assert.equal(ok.siteUrl, 'https://www.lumedrama.com');

  const wrongHost = meta.resolvePublishPolicy({
    env: {
      NEXT_PUBLIC_SITE_URL: 'https://staging.lumedrama.com',
      SITE_INDEX_ALLOWLIST: 'www.lumedrama.com,lumedrama.com',
    },
    req: null,
  });
  assert.equal(wrongHost.indexable, false, '不在批准白名单的域名不得开启索引');

  const privateHost = meta.resolvePublishPolicy({
    env: {
      NEXT_PUBLIC_SITE_URL: 'http://127.0.0.1:83',
      SITE_INDEX_ALLOWLIST: '127.0.0.1',
    },
    req: null,
  });
  assert.equal(privateHost.indexable, false, '本机地址即使列入白名单也不得索引');
});

test('L72 resolvePublishPolicy：站点地址或白名单配置异常时不开启索引', () => {
  for (const env of [
    { NEXT_PUBLIC_SITE_URL: 'not a url', SITE_INDEX_ALLOWLIST: 'lumedrama.com' },
    { NEXT_PUBLIC_SITE_URL: 'https://lumedrama.com', SITE_INDEX_ALLOWLIST: ',, ,,' },
    { NEXT_PUBLIC_SITE_URL: 'https://lumedrama.com', SITE_INDEX_ALLOWLIST: 'evil-lumedrama.com' },
    { NEXT_PUBLIC_SITE_URL: '', SITE_INDEX_ALLOWLIST: '' },
  ]) {
    const policy = meta.resolvePublishPolicy({ env, req: { headers: { host: 'lumedrama.com' } } });
    assert.equal(policy.indexable, false, `异常配置不应索引：${JSON.stringify(env)}`);
  }
});

test('L72 发布策略配置接线：模板、compose 注入与手册齐备', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const readRel = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

  const envExample = readRel('frontend/.env.example');
  assert.match(envExample, /SITE_INDEX_ALLOWLIST/, 'H5 环境模板应说明批准域名白名单（服务端变量）');

  const compose = readRel('deploy/compose.yaml');
  const frontendBlock = compose.slice(compose.indexOf('  frontend:'), compose.indexOf('\nvolumes:'));
  assert.match(
    frontendBlock,
    /SITE_INDEX_ALLOWLIST: \$\{SITE_INDEX_ALLOWLIST:-\}/,
    'compose frontend 必须运行期注入 SITE_INDEX_ALLOWLIST'
  );
  assert.match(
    frontendBlock,
    /NEXT_PUBLIC_SITE_URL: \$\{NEXT_PUBLIC_SITE_URL:-\}/,
    'compose frontend 必须注入站点绝对地址（canonical/发布策略）'
  );
  assert.match(
    readRel('frontend/Dockerfile'),
    /ARG NEXT_PUBLIC_SITE_URL/,
    '前端镜像构建期需注入 NEXT_PUBLIC_SITE_URL'
  );

  const runbook = readRel('docs/runbooks/seo-visibility.md');
  for (const token of ['NEXT_PUBLIC_SITE_URL', 'SITE_INDEX_ALLOWLIST', 'noindex', 'canonical', 'robots.txt']) {
    assert.ok(runbook.includes(token), `SEO 可见性手册缺少要素：${token}`);
  }
});
