'use strict';

/**
 * L33 语言地区路由与 SSR 回归。
 *
 * 单元层：标准区域标签归一化、旧代码/旧链接别名、浏览器偏好匹配、
 *         解析优先级（URL > 手选 > 浏览器 > 默认）、RTL 方向、cookie 持久化。
 * 集成层（FRONTEND_LOCALE_SELF_BOOT=1）：直接访问地区 URL 时 SSR HTML 的
 *         lang/dir 与客户端路由一致；旧前缀重定向到标准标签。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:net');
const path = require('node:path');
const fs = require('node:fs');

const {
  LANGS,
  DEFAULT_LOCALE,
  LOCALE_COOKIE,
  LOCALE_STORAGE_KEY,
  normalizeLocale,
  isSupportedLocale,
  getLangMeta,
  getMenuLanguages,
  FEATURED_LOCALES,
  getLanguageChoices,
  getLangCode,
  getTagForCode,
  getLangDir,
  getLocales,
  matchBrowserLanguage,
  resolveInitialLocale,
  parseCookieHeader,
  getStoredLocaleFromCookies,
  serializeLocaleCookie,
  getLegacyLocaleRedirects,
} = require('../lib/locale');

test('eight featured markets keep direct links and custom language selections intact', () => {
  const expected = ['zh-CN', 'en-US', 'ja-JP', 'ko-KR', 'id-ID', 'vi-VN', 'pt-BR', 'es-MX'];
  const tags = (input) => getLanguageChoices(input).map(({ tag }) => tag);
  assert.deepEqual(FEATURED_LOCALES, expected);
  assert.deepEqual(tags().slice(0, 8), expected);
  assert.equal(new Set(tags([])).size, 22);
  assert.deepEqual(tags(['ar-SA', 'pt-BR', 'en', 'ja-JP']), ['en-US', 'ja-JP', 'pt-BR', 'ar-SA']);
  assert.deepEqual(tags(['fr-FR']), ['fr-FR']);
  assert.deepEqual(tags(expected), expected);
  assert.equal(normalizeLocale('ar-SA'), 'ar-SA');
});

// ===== 单元层 =====

test('语言选择只展示运营勾选项，不修改路由与字幕目录', () => {
  assert.deepEqual(getMenuLanguages(), LANGS);
  assert.deepEqual(getMenuLanguages([]), LANGS);
  assert.deepEqual(getMenuLanguages(['invalid']), LANGS);
  assert.deepEqual(getMenuLanguages(['ar-SA', 'en', 'ar', 'invalid']).map((l) => l.tag), ['en-US', 'ar-SA']);
  assert.equal(getLangMeta('ur-PK').rtl, true);
  assert.equal(getLocales().length, 22);
});

test('单元：标准区域标签归一化与旧内部代码迁移', () => {
  assert.equal(normalizeLocale('zh-Hant'), 'zh-Hant');
  assert.equal(normalizeLocale('ZH-hant'), 'zh-Hant');
  assert.equal(normalizeLocale('zh_TW'), 'zh-Hant');
  assert.equal(normalizeLocale('zht'), 'zh-Hant'); // 原繁体内部代码
  assert.equal(normalizeLocale('zh'), 'zh-CN');
  assert.equal(normalizeLocale('es'), 'es-MX');
  assert.equal(normalizeLocale('pt-BR'), 'pt-BR');
  assert.equal(normalizeLocale('pt-PT'), 'pt-BR');
  assert.equal(normalizeLocale('en'), 'en-US');
  assert.equal(normalizeLocale('en-GB'), 'en-US');
  assert.equal(normalizeLocale(''), null);
  assert.equal(normalizeLocale('not-a-locale'), null);
  assert.equal(normalizeLocale(undefined), null);
  assert.ok(isSupportedLocale('zh-Hant'));
  assert.ok(!isSupportedLocale('xx-YY'));
});

test('单元：语言目录含标准标签且可双向映射', () => {
  const locales = getLocales();
  assert.equal(locales.length, LANGS.length);
  for (const tag of ['zh-CN', 'zh-Hant', 'es-MX', 'pt-BR']) {
    assert.ok(locales.includes(tag), `缺少标准标签 ${tag}`);
  }
  assert.equal(getLangCode('zh-Hant'), 'zht');
  assert.equal(getLangCode('zh-CN'), 'zh');
  assert.equal(getLangCode('es-MX'), 'es');
  assert.equal(getTagForCode('zht'), 'zh-Hant');
  assert.equal(getTagForCode('pt'), 'pt-BR');
  assert.equal(DEFAULT_LOCALE, 'zh-CN');
  assert.equal(getLangMeta('zht').name, '繁體中文');
});

test('单元：RTL 方向只随目录变化', () => {
  assert.equal(getLangDir('ar-SA'), 'rtl');
  assert.equal(getLangDir('ur-PK'), 'rtl');
  assert.equal(getLangDir('zh-Hant'), 'ltr');
  assert.equal(getLangDir('en-US'), 'ltr');
});

test('单元：Accept-Language 精确命中优先、其次主语言回退', () => {
  assert.equal(matchBrowserLanguage('fr-FR,fr;q=0.9,en;q=0.8'), 'fr-FR');
  assert.equal(matchBrowserLanguage('es-ES,es;q=0.9'), 'es-MX'); // 主语言回退
  assert.equal(matchBrowserLanguage('ja-JP,ja;q=0.9'), 'ja-JP');
  assert.equal(matchBrowserLanguage('en-US,en;q=0.9'), 'en-US');
  assert.equal(matchBrowserLanguage('de-DE,de;q=0.9'), 'de-DE');
  assert.equal(matchBrowserLanguage(''), null);
  assert.equal(matchBrowserLanguage('sv-SE,sv;q=0.9'), null); // 不支持
});

test('单元：解析优先级 URL > 手选 > 浏览器 > 默认', () => {
  assert.deepEqual(
    resolveInitialLocale({ urlLocale: 'ar-SA', storedLocale: 'en-US', acceptLanguage: 'fr-FR' }),
    { locale: 'ar-SA', source: 'url' }
  );
  assert.deepEqual(
    resolveInitialLocale({ storedLocale: 'en-US', acceptLanguage: 'fr-FR' }),
    { locale: 'en-US', source: 'stored' }
  );
  assert.deepEqual(resolveInitialLocale({ acceptLanguage: 'fr-FR' }), {
    locale: 'fr-FR',
    source: 'browser',
  });
  assert.deepEqual(resolveInitialLocale({}), { locale: DEFAULT_LOCALE, source: 'default' });
  // 旧手选代码也能被识别
  assert.deepEqual(resolveInitialLocale({ storedLocale: 'zht' }), {
    locale: 'zh-Hant',
    source: 'stored',
  });
});

test('单元：手选语言 cookie 读写与旧 localStorage 键兼容', () => {
  const serialized = serializeLocaleCookie('zh-Hant');
  assert.match(serialized, new RegExp(`^${LOCALE_COOKIE}=zh-Hant`));
  assert.match(serialized, /Path=\//);
  assert.equal(parseCookieHeader(serialized)[LOCALE_COOKIE], 'zh-Hant');
  assert.equal(getStoredLocaleFromCookies(`a=b; ${LOCALE_COOKIE}=es-MX; c=d`), 'es-MX');
  assert.equal(getStoredLocaleFromCookies(`${LOCALE_COOKIE}=zht`), 'zh-Hant');
  assert.equal(getStoredLocaleFromCookies(''), null);
  assert.equal(LOCALE_STORAGE_KEY, 'app_lang');
});

test('单元：历史链接前缀重定向表覆盖 zht 与常见别名', () => {
  const redirects = getLegacyLocaleRedirects();
  const bySource = new Map(redirects.map((r) => [r.source, r.destination]));
  assert.equal(bySource.get('/zht/:path*'), '/zh-Hant/:path*');
  assert.equal(bySource.get('/zh-tw/:path*'), '/zh-Hant/:path*');
  assert.equal(bySource.get('/zh/:path*'), '/zh-CN/:path*');
  assert.equal(bySource.get('/en/:path*'), '/en-US/:path*');
  // 标准标签自身不需要重定向
  assert.equal(bySource.get('/zh-Hant/:path*'), undefined);
  for (const row of redirects) {
    assert.ok(row.permanent);
    assert.ok(normalizeLocale(row.destination.split('/')[1]));
  }
});

// ===== 集成层（自举隔离实例） =====

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.FRONTEND_LOCALE_PORT || 18250);
const BASE = `http://127.0.0.1:${PORT}`;
const SELF_BOOT = process.env.FRONTEND_LOCALE_SELF_BOOT === '1';
const STARTED = Date.now();

let child = null;

before(async () => {
  if (!SELF_BOOT) return;
  const buildId = path.join(ROOT, '.next', 'BUILD_ID');
  assert.ok(fs.existsSync(buildId), '缺少 frontend production build，请先执行 npm --prefix frontend run build');
  // 先确认测试端口可独占，避免把已有服务返回的 200 当成本次启动成功。
  const probe = createServer();
  probe.listen(PORT, '127.0.0.1');
  await once(probe, 'listening');
  await new Promise((resolve) => probe.close(resolve));
  const nextBin = path.join(ROOT, 'node_modules', 'next', 'dist', 'bin', 'next');
  child = spawn(process.execPath, [nextBin, 'start', '-H', '127.0.0.1', '-p', String(PORT)], {
    cwd: ROOT,
    env: {
      ...process.env,
      NEXT_PUBLIC_API_BASE: 'http://127.0.0.1:18230',
      SERVER_API_BASE: 'http://127.0.0.1:18230',
      NEXT_PUBLIC_CLIENT_KEY: 'l33-client-key',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => process.stdout.write(`[frontend] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stderr.write(`[frontend] ${chunk}`));
  const deadline = Date.now() + 60000;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode) {
      throw new Error(`前端就绪前退出：${child.signalCode || child.exitCode}`);
    }
    try {
      const res = await fetch(`${BASE}/zh-CN/shopping`, { redirect: 'error', signal: AbortSignal.timeout(2000) });
      await res.body?.cancel();
      if (res.status === 200) {
        ready = true;
        break;
      }
    } catch {
      /* retry */
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  assert.ok(ready, `前端未在 60s 内就绪（端口 ${PORT}）`);
});

after(async () => {
  if (child && child.exitCode === null && !child.signalCode) {
    const exited = once(child, 'exit');
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    try {
      child.kill('SIGTERM');
      await exited;
    } finally {
      clearTimeout(timer);
    }
  }
});

async function fetchHtml(urlPath) {
  const res = await fetch(BASE + urlPath, { redirect: 'manual' });
  return { status: res.status, location: res.headers.get('location') || '', body: await res.text() };
}

test('集成：地区 URL 的 SSR HTML lang 与目录一致', { skip: !SELF_BOOT }, async () => {
  const res = await fetchHtml('/zh-Hant/shopping');
  assert.equal(res.status, 200);
  assert.match(res.body, /<html[^>]*lang="zh-Hant"/);
  assert.match(res.body, /dir="ltr"/);
  assert.match(res.body, /"locale":"zh-Hant"/);

  const en = await fetchHtml('/en-US/shopping');
  assert.equal(en.status, 200);
  assert.match(en.body, /<html[^>]*lang="en-US"/);
  assert.match(en.body, /"locale":"en-US"/);
});

test('集成：帮助与专题页的 SSR 标题是完整文本', { skip: !SELF_BOOT }, async () => {
  for (const path of ['/cms', '/fandom', '/fandom-article']) {
    const res = await fetchHtml('/en-US' + path);
    assert.equal(res.status, 200, path);
    const title = res.body.match(/<title[^>]*>(.*?)<\/title>/)?.[1];
    assert.match(title, /^[^<]+ · [^<]+$/, path);
  }
});

test('集成：各地区首屏只携带当前语言和英文回退', { skip: !SELF_BOOT }, async () => {
  const catalog = require('../lib/i18nData.json');
  for (const { code, tag } of LANGS) {
    const res = await fetchHtml('/' + tag + '/shopping');
    assert.equal(res.status, 200, tag);
    const match = res.body.match(/<script id="site-messages" type="application\/json">([^<]+)<\/script>/);
    assert.ok(match, tag);
    const data = JSON.parse(match[1]);
    assert.deepEqual(Object.keys(data).sort(), [...new Set([code, 'en'])].sort());
    assert.deepEqual(data[code], catalog[code], tag);
    assert.deepEqual(data.en, catalog.en, tag);
  }
});

test('集成：RTL 语言的 SSR HTML 同步 dir=rtl', { skip: !SELF_BOOT }, async () => {
  const res = await fetchHtml('/ar-SA/shopping');
  assert.equal(res.status, 200);
  assert.match(res.body, /<html[^>]*lang="ar-SA"/);
  assert.match(res.body, /dir="rtl"/);
});

test('集成：默认语言保持无前缀且旧链接兼容', { skip: !SELF_BOOT }, async () => {
  const plain = await fetchHtml('/shopping');
  assert.equal(plain.status, 200);
  assert.match(plain.body, /<html[^>]*lang="zh-CN"/);

  const legacy = await fetchHtml('/zht/series/abc');
  assert.ok([307, 308].includes(legacy.status), `旧链接应重定向，实际 ${legacy.status}`);
  assert.match(legacy.location, /^\/zh-Hant\/series\/abc$/);
});

test('集成：不存在的地区前缀不做静默重定向', { skip: !SELF_BOOT }, async () => {
  const res = await fetchHtml('/xx-YY/shopping');
  assert.equal(res.status, 404);
});

test('集成：耗时统计输出', { skip: !SELF_BOOT }, () => {
  console.log(`L33 自举验证耗时 ${Date.now() - STARTED}ms（端口 ${PORT}）`);
});
