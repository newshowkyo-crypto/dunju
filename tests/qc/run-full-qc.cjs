'use strict';

/**
 * P2 全站 QC：前后台/API 映射 + 隔离栈五类角色 + 真实浏览器三视口矩阵。
 *
 * 运行（仓库根目录）：
 *   node tests/qc/run-full-qc.cjs                 # 静态映射 + 隔离栈 + 浏览器矩阵
 *   node tests/qc/run-full-qc.cjs --static-only   # 只做静态映射与源码清单
 *
 * 产物：
 *   tests/qc/route-page-map.json
 *   tests/qc/page-api-map.json
 *   tests/qc/qc-report.json
 *   docs/plans/2026-12-09-short-drama-loop/evidence/PRODUCT-qc-screens/*.png
 *
 * 边界：仅 127.0.0.1、隔离 MongoDB、合成账号；缺浏览器时如实记 skipped，不冒充通过。
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const EVIDENCE = path.join(ROOT, 'docs', 'plans', '2026-12-09-short-drama-loop', 'evidence');
const SCREEN_DIR = path.join(EVIDENCE, 'PRODUCT-qc-screens');
const STATIC_ONLY = process.argv.includes('--static-only');
const QC_REQUIRE_BROWSER = process.env.QC_REQUIRE_BROWSER !== '0';
const PASSWORD = 'QC-Strong-Passw0rd!';

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}
function exists(rel) {
  return fs.existsSync(path.join(ROOT, rel));
}
function writeJson(rel, value) {
  const file = path.join(ROOT, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}
function listFiles(dir, suffix = '.js') {
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) return [];
  return fs.readdirSync(abs).filter((name) => name.endsWith(suffix)).sort();
}

// ===== 静态映射 =====

function joinRoute(mount, sub) {
  const base = mount.replace(/\/$/, '');
  if (!sub || sub === '/') return base || '/';
  return `${base}${sub.startsWith('/') ? '' : '/'}${sub}`;
}

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'];

function endpointsFrom(source, prefix) {
  const endpoints = [];
  for (const method of HTTP_METHODS) {
    const re = new RegExp(`router\\.${method}\\s*\\(\\s*['"\`]([^'"\`]+)`, 'g');
    let match;
    while ((match = re.exec(source))) {
      endpoints.push({ method: method.toUpperCase(), subPath: match[1], path: joinRoute(prefix, match[1]) });
    }
  }
  return endpoints;
}

function collectNestedMounts(source, dir) {
  const nested = [];
  const re = /router\.use\(\s*'([^']+)'\s*,\s*require\('(\.[^']+)'\)/g;
  let match;
  while ((match = re.exec(source))) {
    nested.push({ prefix: match[1], file: withExtension(path.posix.normalize(path.posix.join(dir, match[2])).replace(/\\/g, '/')) });
  }
  return nested;
}

function withExtension(file) {
  return /\.(c?js|jsx|mjs)$/.test(file) ? file : `${file}.js`;
}

function scanApiRoutes() {
  const appSource = read('api/app.js');
  const mounts = [];
  const requireRe = /require\('\.\/routes\/([^']+)'\)/g;
  let match;
  while ((match = requireRe.exec(appSource))) {
    const before = appSource.slice(0, match.index);
    const useIndex = before.lastIndexOf('app.use(');
    if (useIndex === -1) continue;
    const segment = appSource.slice(useIndex, match.index + match[0].length);
    const mountMatch = segment.match(/app\.use\(\s*'([^']+)'/);
    if (mountMatch) mounts.push({ mount: mountMatch[1], routeFile: withExtension(`api/routes/${match[1]}`) });
  }

  const endpointSet = new Map();
  const walk = (routeFile, prefix, seen) => {
    const key = `${routeFile}@${prefix}`;
    if (seen.has(key)) return;
    seen.add(key);
    const source = read(routeFile);
    for (const endpoint of endpointsFrom(source, prefix)) endpointSet.set(`${endpoint.method} ${endpoint.path}`, endpoint);
    for (const nested of collectNestedMounts(source, path.posix.dirname(routeFile))) {
      walk(nested.file, joinRoute(prefix, nested.prefix), seen);
    }
  };
  const seen = new Set();
  for (const item of mounts) walk(item.routeFile, item.mount, seen);

  // 独立 app.METHOD 路由（健康检查、政策文件等）。
  for (const method of HTTP_METHODS) {
    const re = new RegExp(`app\\.${method}\\s*\\(\\s*['"\`]([^'"\`]+)`, 'g');
    let direct;
    while ((direct = re.exec(appSource))) {
      endpointSet.set(`${method.toUpperCase()} ${direct[1]}`, { method: method.toUpperCase(), subPath: direct[1], path: direct[1], direct: true });
    }
  }

  return { mounts, routes: [...endpointSet.values()].sort((a, b) => `${a.method} ${a.path}`.localeCompare(`${b.method} ${b.path}`)) };
}

function scanAdmin() {
  const layout = read('admin/components/Layout.js');
  const menuHrefs = [...layout.matchAll(/href:\s*'([^']+)'/g)].map((match) => match[1]);
  const pages = listFiles('admin/pages')
    .filter((name) => !name.startsWith('_'))
    .map((name) => {
    const file = `admin/pages/${name}`;
    const source = read(file);
    const apis = [...new Set([...source.matchAll(/['"`]((?:\/api\/)?(?:client|admin)\/[^'"`\s?]+)/g)].map((match) => match[1]))];
    return {
      file,
      // Next pages 路由：index.js 对应站点根路径，而不是字面量 /index。
      route: name === 'index.js' ? '/' : `/${name.replace(/\.js$/, '')}`,
      apis,
      loading: /loading|Spinner|skeleton|isPending/i.test(source),
      error: /error|catch|Alert/i.test(source),
      empty: /empty|暂无|没有数据|No data/i.test(source),
    };
  });
  const deadMenu = menuHrefs.filter((href) => href !== '/logout' && !exists(`admin/pages${href}.js`));
  return { menuHrefs, pages, deadMenu };
}

function scanFrontend() {
  const pages = [];
  const walk = (dir, prefix) => {
    for (const name of fs.readdirSync(path.join(ROOT, dir))) {
      const rel = `${dir}/${name}`;
      const abs = path.join(ROOT, rel);
      if (fs.statSync(abs).isDirectory()) {
        walk(rel, `${prefix}/${name}`);
      } else if (name.endsWith('.js') && !name.startsWith('_')) {
        const route = `${prefix}/${name.replace(/\.js$/, '')}`.replace(/\/index$/, '') || '/';
        const source = read(rel);
        pages.push({
          file: rel,
          route,
          ssr: /getServerSideProps|getStaticProps/.test(source),
          apis: [...new Set([...source.matchAll(/['"`]((?:\/api\/)?(?:client|admin)\/[^'"`\s?]+)/g)].map((match) => match[1]))],
          loading: /loading|Spinner|skeleton|isPending/i.test(source),
          error: /error|catch|ErrorBoundary|_alert/i.test(source),
          empty: /empty|暂无|没有数据|No data/i.test(source),
        });
      }
    }
  };
  walk('frontend/pages', '');
  return pages.sort((a, b) => a.route.localeCompare(b.route));
}

function scanI18n() {
  const data = JSON.parse(read('frontend/lib/i18nData.json'));
  const languages = Object.keys(data).sort();
  const { flattenDict, diffLanguage } = require('../../frontend/scripts/check-locales.cjs');
  const referenceLang = require('../../frontend/lib/locale').FALLBACK_CODE;
  const reference = flattenDict(data[referenceLang]);
  const counts = {};
  const missing = {};
  const variables = {};
  for (const lang of languages) {
    const dict = flattenDict(data[lang]);
    counts[lang] = Object.keys(dict).length;
    const diff = diffLanguage(reference, dict);
    if (diff.missing.length) missing[lang] = diff.missing;
    if (diff.varDiff.length) variables[lang] = diff.varDiff;
  }
  return { referenceLang, languages, counts, missing, variables };
}

const SKIP_DIRS = new Set(['node_modules', '.next', '.cache', '.turbo', 'dist', 'out', 'coverage']);

function collectSourceFiles(dir) {
  const files = [];
  const walk = (current) => {
    for (const name of fs.readdirSync(path.join(ROOT, current))) {
      if (SKIP_DIRS.has(name)) continue;
      const rel = `${current}/${name}`;
      if (fs.statSync(path.join(ROOT, rel)).isDirectory()) walk(rel);
      else if (/\.(js|jsx)$/.test(name)) files.push(rel);
    }
  };
  walk(dir);
  return files;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function countReferences(sourceFiles, route) {
  const re = new RegExp(`${escapeRegExp(route)}(?:[?\\s'"\`]|$)`, 'gm');
  let count = 0;
  for (const file of sourceFiles) {
    const matches = read(file).match(re);
    if (matches) count += matches.length;
  }
  return count;
}

// ===== 隔离栈五类角色 =====

async function bootStack() {
  const harness = require('../e2e/harness.cjs');
  return harness.boot('operations');
}

async function roleMatrix(stack) {
  const suffix = Date.now().toString(36);
  const results = {};
  const { createRequire } = require('node:module');
  const apiRequire = createRequire(path.join(ROOT, 'api/package.json'));
  const mongoose = apiRequire('mongoose');
  const { connectTestMongoose } = require('../../api/test/helpers/test-db');
  await connectTestMongoose(stack.mongoUri);
  const User = apiRequire('./models/User');
  try {
    // 1) 游客：公开页可读，受保护接口必须拒绝。
    const guestHome = await fetch(`${stack.bases.frontend}/`);
  const guestProfile = await stack.client('GET', '/user/fetchProfile');
  results.guest = {
    homeStatus: guestHome.status,
    protectedStatus: guestProfile.status,
    ok: guestHome.status === 200 && guestProfile.status === 401,
  };

  // 2) 正常已验证用户。
  const User = require(path.join(ROOT, 'api/models/User'));
  const verifiedEmail = `qc-verified-${suffix}@example.test`;
  const verifiedReg = await stack.client('POST', '/user/loginOrSignUp', {
    body: { name: 'QC Verified', email: verifiedEmail, password: PASSWORD },
  });
  const verifiedToken = verifiedReg.json?.data?.token;
  await User.updateOne({ email: verifiedEmail }, { emailVerified: true });
  const verifiedProfile = await stack.client('GET', '/user/fetchProfile', { token: verifiedToken });
  results.normalUser = {
    registerStatus: verifiedReg.status,
    profileStatus: verifiedProfile.status,
    emailVerified: verifiedProfile.json?.data?.emailVerified,
    ok: verifiedReg.status === 200 && verifiedProfile.status === 200 && verifiedProfile.json?.data?.emailVerified === true,
  };

  // 3) 封禁用户：登录被拒且不签发会话。
  const bannedEmail = `qc-banned-${suffix}@example.test`;
  const bannedReg = await stack.client('POST', '/user/loginOrSignUp', {
    body: { name: 'QC Banned', email: bannedEmail, password: PASSWORD },
  });
  await User.updateOne({ email: bannedEmail }, { isBlocked: true, emailVerified: true });
  const bannedLogin = await stack.client('POST', '/user/loginOrSignUp', {
    body: { name: 'QC Banned', email: bannedEmail, password: PASSWORD },
  });
  results.bannedUser = {
    registerStatus: bannedReg.status,
    loginStatus: bannedLogin.status,
    code: bannedLogin.json?.code,
    ok: bannedReg.status === 200 && bannedLogin.status === 403 && bannedLogin.json?.code === 'ACCOUNT_BLOCKED',
  };

  // 4) 未验证用户：可登录，但账号明确标记未验证。
  const unverifiedEmail = `qc-unverified-${suffix}@example.test`;
  const unverifiedReg = await stack.client('POST', '/user/loginOrSignUp', {
    body: { name: 'QC Unverified', email: unverifiedEmail, password: PASSWORD },
  });
  const unverifiedToken = unverifiedReg.json?.data?.token;
  const unverifiedProfile = await stack.client('GET', '/user/fetchProfile', { token: unverifiedToken });
  results.unverifiedUser = {
    loginStatus: unverifiedReg.status,
    profileStatus: unverifiedProfile.status,
    emailVerified: unverifiedProfile.json?.data?.emailVerified,
    ok: unverifiedReg.status === 200 && unverifiedProfile.status === 200 && unverifiedProfile.json?.data?.emailVerified === false,
  };

  // 5) 无权限：普通客户端令牌访问后台接口必须 401/403。
  const harness = require('../e2e/harness.cjs');
  const forbidden = await stack.request('api', 'GET', '/api/admin/setting/fetchSettingByAdmin', {
    key: harness.KEYS.CLIENT_KEY,
    token: unverifiedToken,
  });
  results.noPermission = {
    status: forbidden.status,
    code: forbidden.json?.code,
    ok: forbidden.status === 401 || forbidden.status === 403,
  };

  return results;
  } finally {
    await mongoose.connection.close().catch(() => {});
  }
}

// ===== 浏览器矩阵 =====

function findInstalledChromium() {
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH || 'D:/dev-tools/playwright-browsers';
  if (!fs.existsSync(root)) return null;
  const candidates = [];
  for (const name of fs.readdirSync(root)) {
    const match = /^chromium-(\d+)$/.exec(name);
    if (!match) continue;
    const exe = path.join(root, name, 'chrome-win64', 'chrome.exe');
    const alt = path.join(root, name, 'chrome-win', 'chrome.exe');
    if (fs.existsSync(exe)) candidates.push({ revision: Number(match[1]), exe });
    else if (fs.existsSync(alt)) candidates.push({ revision: Number(match[1]), exe: alt });
  }
  candidates.sort((a, b) => b.revision - a.revision);
  return candidates[0]?.exe || null;
}

async function loadPlaywright() {
  const modulePath = ['node_modules/playwright', '_tmp_pw/node_modules/playwright']
    .map((item) => path.join(ROOT, 'tests/e2e', item)).find((item) => fs.existsSync(item));
  if (!modulePath) return { error: '未安装 Playwright（tests/e2e）' };
  const { chromium } = require(modulePath);
  const explicit = process.env.QC_CHROMIUM_EXECUTABLE;
  const attempts = explicit ? [explicit] : [undefined, findInstalledChromium() || undefined];
  let lastError = null;
  for (const executablePath of attempts) {
    try {
      const browser = await chromium.launch({ headless: true, executablePath, args: ['--autoplay-policy=no-user-gesture-required'] });
      return { chromium, browser, executablePath };
    } catch (error) {
      lastError = error;
    }
  }
  return { error: `浏览器启动失败：${lastError?.message || '未知错误'}` };
}

const SCREENSHOTS_ENABLED = String(process.env.QC_SCREENSHOTS || '') === '1';

async function inspectPage(page, url, viewportName) {
  const problems = new Set();
  let profileLoaded = false;
  const onError = (e) => problems.add('pageerror:' + e.name);
  const onResponse = (r) => {
    const pathname = new URL(r.url()).pathname;
    if (pathname.endsWith('/user/fetchProfile') && r.ok()) profileLoaded = true;
    if (pathname.startsWith('/api/') && r.status() >= 400) problems.add(r.status() + ' ' + pathname);
  };
  const onFailure = (req) => {
    const pathname = new URL(req.url()).pathname;
    if (pathname.startsWith('/api/') && !req.failure()?.errorText.includes('ERR_ABORTED')) problems.add('network ' + pathname);
  };
  page.on('pageerror', onError);
  page.on('response', onResponse);
  page.on('requestfailed', onFailure);
  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForLoadState('networkidle', { timeout: 6500 });
  await page.evaluate(() => document.fonts.ready);
  const detail = await page.evaluate(() => ({
    playing: [...document.querySelectorAll('video')].some((v) => v.readyState >= 2 && v.currentTime > 0),
    seriesVisible: document.body?.innerText?.includes('QC Series') || false,
    finalPath: location.pathname,
    heading: document.querySelector('h1')?.textContent.trim() || '',
    passwordForm: Boolean(document.querySelector('form #oldPassword') && document.querySelector('form #confirmPassword')),
    adminVisible: Boolean(document.querySelector('.ops-shell h1')),
    viewerVisible: Boolean(localStorage.getItem('user_token')) && !document.querySelector('dialog[open] input[type="password"]'),
    brokenImages: [...document.images].filter((img) => img.clientWidth && img.complete && !img.naturalWidth).length,
    title: document.title,
    lang: document.documentElement.lang,
    dir: document.documentElement.dir,
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    images: document.querySelectorAll('img').length,
    imagesWithoutAlt: [...document.querySelectorAll('img')].filter((img) => img.getAttribute('alt') === null && img.getAttribute('aria-hidden') !== 'true').length,
    buttons: document.querySelectorAll('button').length,
    unnamedButtons: [...document.querySelectorAll('button')].filter((btn) => !(btn.textContent?.trim() || btn.getAttribute('aria-label') || btn.getAttribute('title') || btn.getAttribute('aria-labelledby') || btn.querySelector('img[alt]:not([alt=""])'))).length,
    inputs: document.querySelectorAll('input').length,
    unlabeledInputs: [...document.querySelectorAll('input')].filter((input) => input.type !== 'hidden' && !(input.getAttribute('aria-label') || input.labels?.length || input.getAttribute('aria-labelledby') || input.getAttribute('placeholder') || (input.id && document.querySelector(`label[for="${input.id}"]`)))).length,
    a11ySamples: {
      images: [...document.querySelectorAll('img')]
        .filter((img) => img.getAttribute('alt') === null && img.getAttribute('aria-hidden') !== 'true')
        .slice(0, 8)
        .map((img) => ({ src: (img.getAttribute('src') || '').slice(0, 80), ariaHidden: img.getAttribute('aria-hidden') })),
      buttons: [...document.querySelectorAll('button')]
        .filter((btn) => !(btn.textContent?.trim() || btn.getAttribute('aria-label') || btn.getAttribute('title') || btn.getAttribute('aria-labelledby') || btn.querySelector('img[alt]:not([alt=""])')))
        .slice(0, 12)
        .map((btn) => ({ text: (btn.textContent || '').trim().slice(0, 40), aria: btn.getAttribute('aria-label'), cls: String(btn.className || '').slice(0, 80) })),
      inputs: [...document.querySelectorAll('input')]
        .filter((input) => input.type !== 'hidden' && !(input.getAttribute('aria-label') || input.labels?.length || input.getAttribute('aria-labelledby') || input.getAttribute('placeholder') || (input.id && document.querySelector(`label[for="${input.id}"]`))))
        .slice(0, 12)
        .map((input) => ({ type: input.type, name: input.name, id: input.id, placeholder: input.placeholder, aria: input.getAttribute('aria-label') })),
    },
  }));
  detail.viewerVisible = detail.viewerVisible && profileLoaded;
  page.off('pageerror', onError);
  page.off('response', onResponse);
  page.off('requestfailed', onFailure);
  const pathPart = url.replace(/^https?:\/\/[^/]+/, '') || '/';
  const slug = pathPart === '/' ? 'home' : pathPart.replace(/^\/|\/$/g, '').replace(/[^a-zA-Z0-9_-]/g, '_');
  let file = null;
  let screenshot = null;
  if (SCREENSHOTS_ENABLED) {
    fs.mkdirSync(SCREEN_DIR, { recursive: true });
    file = path.join(SCREEN_DIR, `${viewportName}-${slug}.png`);
    await page.screenshot({ path: file, fullPage: false });
    screenshot = path.relative(ROOT, file);
  }
  const overflow = detail.scrollWidth > detail.clientWidth + 1;
  const accessibilityIssues = detail.imagesWithoutAlt + detail.unnamedButtons + detail.unlabeledInputs;
  return {
    viewport: viewportName,
    url,
    status: response?.status() || 0,
    screenshot,
    problems: [...problems],
    horizontalOverflow: overflow,
    accessibilityIssues,
    detail,
    ok: (response?.status() || 0) === 200 && !problems.size && !overflow && accessibilityIssues === 0 && !detail.brokenImages,
  };
}

async function browserMatrix(stack) {
  const viewports = [
    { name: 'desktop', width: 1280, height: 720 },
    { name: 'tablet', width: 820, height: 1180 },
    { name: 'mobile', width: 390, height: 844 },
  ];
  const routes = ['/', '/for-you', '/login', '/account'];
  fs.mkdirSync(SCREEN_DIR, { recursive: true });
  const playwright = await loadPlaywright();
  if (playwright.error) return { skipped: true, reason: playwright.error, results: [] };

  const results = [];
  try {
    for (const viewport of viewports) {
      const context = await playwright.browser.newContext({ viewport: { width: viewport.width, height: viewport.height } });
      const page = await context.newPage();
      for (const route of routes) {
        const url = `${stack.bases.frontend}${route}`;
        try {
          results.push(await inspectPage(page, url, viewport.name));
        } catch (error) {
          results.push({ viewport: viewport.name, url, status: 0, ok: false, error: error.message });
        }
      }
      await context.close();
    }

    // RTL 语言路由：阿语/乌尔都语必须 dir=rtl。
    const context = await playwright.browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    for (const locale of ['ar-SA', 'ur-PK']) {
      const url = `${stack.bases.frontend}/${locale}/`;
      try {
        const result = await inspectPage(page, url, `rtl-${locale}`);
        results.push({ ...result, rtl: result.detail.dir === 'rtl', ok: result.ok && result.detail.dir === 'rtl' });
      } catch (error) {
        results.push({ viewport: `rtl-${locale}`, url, status: 0, ok: false, error: error.message });
      }
    }
    await context.close();
  } finally {
    await playwright.browser.close().catch(() => {});
  }
  return { skipped: false, results };
}

// ===== G5 逐页 QC 矩阵（27 后台 + 37 前台） =====

const SECRET_PATTERNS = [
  /sk_live_[A-Za-z0-9]{8,}/,
  /\bre_[A-Za-z0-9]{16,}\b/,
  /whsec_[A-Za-z0-9]{16,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];
const PROTECTED_FRONTEND = /^\/(account(?!\/vip)|my-list|rewards|dashboard)(\/|$)/;
const OPERATOR_ACCESS = new Set(['/', '/Registration', '/login', '/forgotPassword', '/reset-password']);
const TEXT_ENDPOINTS = new Set(['/robots.txt', '/sitemap.xml']);
// 路由语言标签以 next.config i18n.locales（frontend/lib/locale）为准，
// 而不是翻译词典的语言代码；默认语种 zh-CN、英语 en-US、阿语 ar-SA（RTL）。
const LOCALE_VARIANTS = ['en-US', 'zh-CN', 'ar-SA'];
const FRONTEND_DESTRUCTIVE = new Set(['/account/delete']);

const ADMIN_FORM_EVIDENCE = {
  '/': ['tests/smoke/web.spec.cjs'],
  '/AuthCheck': ['api/test/session-policy.test.js'],
  '/Registration': ['api/test/account-verification.test.js'],
  '/ViewShortVideo': ['api/test/local-transcode-flow.test.js'],
  '/banner': ['api/test/import-assets.test.js', 'api/test/catalog-localization.test.js'],
  '/changePassword': ['api/test/session-policy.test.js'],
  '/coinPlan': ['api/test/checkout-gating.test.js'],
  '/coinPlanHistory': ['api/test/account-read-policy.test.js'],
  '/credentials': ['api/test/credential-center.test.js', 'api/test/provider-probes.test.js'],
  '/dashboard': ['api/test/selfboot-matrix.test.js'],
  '/episodeList': ['api/test/transcode-enqueue-recovery.test.js'],
  '/filmCategory': ['api/test/catalog-localization.test.js'],
  '/filmList': ['api/test/import-assets.test.js'],
  '/forgotPassword': ['api/test/email-link-flows.test.js'],
  '/login': ['api/test/account-verification.test.js', 'api/test/session-policy.test.js'],
  '/market': ['api/test/market-admin.test.js'],
  '/orderHistory': ['api/test/payment-fulfillment.test.js'],
  '/profile': ['api/test/data-requests.test.js'],
  '/reports': ['api/test/data-requests.test.js', 'api/test/extended-data-requests.test.js'],
  '/reset-password': ['api/test/email-recovery-policy.test.js'],
  '/reward': ['api/test/reward-policy.test.js', 'api/test/ledger.test.js'],
  '/setting': ['api/test/feature-flags.test.js', 'api/test/public-settings.test.js'],
  '/settingPage': ['tests/smoke/web.spec.cjs'],
  '/user': ['api/test/account-read-policy.test.js', 'api/test/data-requests.test.js'],
  '/vipPlan': ['api/test/vip-term.test.js'],
};

const VERDICT_RANK = { passed: 0, skipped: 1, blocked: 2, failed: 3 };

function worstVerdict(list) {
  return list.reduce((acc, item) => {
    const verdict = typeof item === 'string' ? item : item?.verdict;
    return VERDICT_RANK[verdict] > VERDICT_RANK[acc] ? verdict : acc;
  }, 'passed');
}

async function seedPages(stack, apiRequire) {
  const Setting = apiRequire('./models/Setting');
  if (!await Setting.exists({})) await Setting.create({ siteName: 'LumeDrama QA' });
  const series = await apiRequire('./models/MovieSeries').create({
    name: 'QC Series', isActive: true, description: 'QC published fixture',
  });
  const file = 'qc-' + series._id + '.mp4';
  const dir = path.join(ROOT, 'api', 'uploads', 'LumeDrama', 'test');
  fs.mkdirSync(dir, { recursive: true });
  const clip = path.join(dir, file);
  const ffmpeg = require('node:child_process').spawnSync(process.env.FFMPEG_BIN || 'ffmpeg',
    ['-n', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=180x320:rate=12', '-t', '6', '-pix_fmt', 'yuv420p', clip],
    { windowsHide: true, timeout: 20000 });
  if (ffmpeg.status !== 0) throw new Error('QC 需要可用的 FFmpeg 生成测试片段');
  process.once('exit', () => fs.rmSync(clip, { force: true }));
  await apiRequire('./models/ShortVideo').create({
    movieSeriesId: series._id, movieSeries: { _id: series._id, name: series.name },
    episodeNumber: 1, coin: 0, duration: 6, isLocked: false, videoUrl: '/uploads/LumeDrama/test/' + file,
  });
  await apiRequire('./models/ContentPage').create(['qc-help', 'fandom-qc-article'].map((name) => ({
    name, slug: name, title: 'QC ' + name, description: 'Published QA content', isActive: true,
  })));
  const login = await stack.client('POST', '/user/loginOrSignUp', {
    body: { name: 'QC Viewer', email: 'qc-' + series._id + '@example.test', password: PASSWORD },
  });
  const viewer = login.json?.data;
  if (!viewer?.token || !viewer.user?._id) throw new Error('QC viewer login failed');
  const userId = viewer.user._id;
  const samples = {
    '/series/[id]': '/series/' + series._id,
    '/episodes/[slug]': '/episodes/episode-1-' + series._id,
    '/watch': '/watch?s=episode-1-' + series._id,
    '/movie-genres/[slug]': '/movie-genres/All-movies',
    '/content/[slug]': '/content/qc-help',
    '/fandom/[slug]': '/fandom/qc-article',
    '/fandom-article': '/fandom-article?s=qc-article',
    '/viewProfile': '/viewProfile?userId=' + userId,
    '/viewProfileHistory': '/viewProfileHistory?userId=' + userId,
    '/ViewShortVideo': '/ViewShortVideo?movieSeriesId=' + series._id,
  };
  return { viewer, samples };
}

async function httpProbe(url, timeoutMs = 20000, { followRedirects = false } = {}) {
  try {
    const res = await fetch(url, {
      redirect: followRedirects ? 'follow' : 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    return {
      status: res.status,
      location: res.headers.get('location') || '',
      contentType: res.headers.get('content-type') || '',
      text,
      error: null,
    };
  } catch (error) {
    return { status: 0, location: '', contentType: '', text: '', error: error.message };
  }
}

function parseHtmlMeta(text) {
  const lang = (text.match(/<html[^>]*\blang="([^"]+)"/i) || [])[1] || '';
  const dir = (text.match(/<html[^>]*\bdir="([^"]+)"/i) || [])[1] || '';
  const title = (text.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '';
  const ssr = text.includes('__NEXT_DATA__') || text.includes('self.__next_f');
  return { lang, dir, title: title.trim(), ssr };
}

function classifyHttp(probe, { dynamic = false, notFoundRoute = false }) {
  if (probe.error) return { verdict: 'failed', detail: `请求错误：${probe.error}` };
  if (probe.status >= 500) return { verdict: 'failed', detail: `HTTP ${probe.status}` };
  if (probe.status === 404) {
    if (notFoundRoute) return { verdict: 'passed', detail: 'HTTP 404（404 页自身）' };
    return { verdict: 'failed', detail: 'HTTP 404' };
  }
  if (probe.status >= 200 && probe.status < 300) return { verdict: 'passed', detail: `HTTP ${probe.status}` };
  if (probe.status >= 300 && probe.status < 400) {
    return { verdict: 'passed', detail: `HTTP ${probe.status} -> ${probe.location || '(无 Location)'}` };
  }
  return { verdict: 'failed', detail: `HTTP ${probe.status}` };
}

function secretLeaks(text) {
  return SECRET_PATTERNS.filter((pattern) => pattern.test(text)).map((pattern) => pattern.source);
}

// 受保护前台页：SSR 为空壳时改用真实浏览器观察游客态是否出现登录引导。
async function guestGuardSignal(playwright, url) {
  if (playwright.error) return { skipped: true, reason: playwright.error };
  const ctx = await playwright.browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForTimeout(1200);
    const observed = await page.evaluate(() => ({
      path: location.pathname,
      text: (document.body?.innerText || '').slice(0, 3000),
      dialogs: [...document.querySelectorAll('[role="dialog"]')].map((el) => el.innerText || '').join(' ').slice(0, 1200),
    }));
    const hay = `${observed.path} ${observed.text} ${observed.dialogs}`.toLowerCase();
    return { loginSignal: /登录|登入|sign in|log ?in|login/.test(hay), path: observed.path };
  } catch (error) {
    return { error: error.message };
  } finally {
    await ctx.close();
  }
}

async function createAdminSession(stack) {
  const { createRequire } = require('node:module');
  const apiRequire = createRequire(path.join(ROOT, 'api/package.json'));
  const mongoose = apiRequire('mongoose');
  const { connectTestMongoose } = require('../../api/test/helpers/test-db');
  await connectTestMongoose(stack.mongoUri);
  try {
    const Admin = apiRequire('./models/Admin');
    const suffix = Date.now().toString(36);
    const email = `qc-page-admin-${suffix}@example.test`;
    await Admin.create({ name: 'QC Page Admin', email, password: PASSWORD });
    const login = await stack.request('api', 'POST', '/api/admin/admin/login', {
      key: require('../e2e/harness.cjs').KEYS.ADMIN_KEY,
      body: { email, password: PASSWORD },
    });
    if (!login.json?.token) throw new Error('QC administrator login failed');
    return { token: login.json.token, ...await seedPages(stack, apiRequire) };
  } finally {
    await mongoose.connection.close().catch(() => {});
  }
}

function emptySummary() {
  return { passed: 0, skipped: 0, blocked: 0, failed: 0 };
}

function tally(summary, verdict) {
  if (summary[verdict] !== undefined) summary[verdict] += 1;
}

async function pageMatrix(stack, { admin, frontend, i18n }) {
  const startedAt = new Date().toISOString();
  const playwright = await loadPlaywright();
  const matrix = {
    schema: 'lumedrama-qc-page-matrix/v1',
    generatedAt: startedAt,
    browserAvailable: !playwright.error,
    browserReason: playwright.error || '',
    frontend: [],
    admin: [],
    locale: { verdicts: [], skipped: Boolean(playwright.error) },
    summary: { frontend: emptySummary(), admin: emptySummary(), total: emptySummary() },
  };

  const { token: adminToken, viewer, samples } = await createAdminSession(stack);

  // ---- 前台逐页 ----
  for (const page of frontend) {
    const dynamic = /\[[^\]]+\]/.test(page.route);
    const route = samples[page.route] || page.route;
    const url = `${stack.bases.frontend}${route}`;
    const probe = await httpProbe(url);
    const meta = parseHtmlMeta(probe.text);
    const dims = {};

    dims.http = classifyHttp(probe, { dynamic, notFoundRoute: page.route === '/404' });
    if (page.route === '/sitemap.xml' && (!probe.contentType.startsWith('application/xml') ||
      !probe.text.includes('<urlset') || !probe.text.includes(samples['/series/[id]']))) {
      dims.http = { verdict: 'failed', detail: '站点地图必须包含本轮已发布剧集' };
    }
    if (page.route === '/robots.txt' && (!probe.contentType.startsWith('text/plain') ||
      !/^Disallow:\s*\/\s*$/mi.test(probe.text))) {
      dims.http = { verdict: 'failed', detail: '本地测试站点禁止抓取' };
    }
    if (['/series/[id]', '/episodes/[slug]'].includes(page.route)) {
      const missing = await httpProbe(stack.bases.frontend + route.replace(/[a-f0-9]{24}$/, '000000000000000000000000'));
      if (missing.status !== 404) dims.http = { verdict: 'failed', detail: '失效内容必须返回 404' };
    }
    dims.ssr = TEXT_ENDPOINTS.has(page.route)
      ? { verdict: 'passed', detail: `文本直出 ${probe.contentType || 'unknown'}` }
      : meta.ssr
        ? { verdict: 'passed', detail: 'SSR/RSC 标记存在' }
        : { verdict: 'skipped', detail: '未检出 SSR 标记（客户端渲染页）' };

    if (PROTECTED_FRONTEND.test(page.route)) {
      const guard = await guestGuardSignal(playwright, url);
      dims.permission = guard?.loginSignal
        ? { verdict: 'passed', detail: '游客在浏览器中看到登录入口' }
        : { verdict: 'failed', detail: '缺少游客登录入口' };
    } else {
      dims.permission = { verdict: 'passed', detail: '公开页面' };
    }

    dims.loading = page.loading
      ? { verdict: 'passed', detail: '源码含加载态处理' }
      : { verdict: 'skipped', detail: '静态启发式未检出加载态（仅发现，不判过）' };
    dims.error = page.error
      ? { verdict: 'passed', detail: '源码含错误处理' }
      : { verdict: 'skipped', detail: '静态启发式未检出错误态（仅发现，不判过）' };
    dims.empty = page.empty
      ? { verdict: 'passed', detail: '源码含空态处理' }
      : { verdict: 'skipped', detail: '静态启发式未检出空态（仅发现，不判过）' };

    dims.formSaveReadback = {
      verdict: 'skipped',
      detail: FRONTEND_DESTRUCTIVE.has(page.route) ? '页面巡检不提交不可逆操作' : '页面巡检只读，写回结果单独核验浏览器用例',
      evidence: ['tests/e2e/support-browser.spec.cjs', 'tests/e2e/rendition-playback.spec.cjs'],
    };

    // 语言/地区变体：默认、英语、阿语（RTL）。
    const localeChecks = [];
    for (const lang of LOCALE_VARIANTS) {
      if (TEXT_ENDPOINTS.has(page.route)) break;
      const variantPath = route === '/' ? `/${lang}` : `/${lang}${route}`;
      const variant = await httpProbe(`${stack.bases.frontend}${variantPath}`, 15000, { followRedirects: true });
      const variantMeta = parseHtmlMeta(variant.text);
      localeChecks.push({ lang, status: variant.status, dir: variantMeta.dir });
    }
    const localeOk = localeChecks.every((item) => {
      if (item.status === 200) return true;
      if (page.route === '/404' && item.status === 404) return true;
      return false;
    });
    const ar = localeChecks.find((item) => item.lang === 'ar-SA');
    const rtlOk = ar ? ar.status !== 200 || ar.dir === 'rtl' : true;
    dims.locale = localeOk && rtlOk
      ? { verdict: 'passed', detail: `变体 ${localeChecks.map((item) => `${item.lang}:${item.status}${item.dir ? `(${item.dir})` : ''}`).join(', ')}` }
      : { verdict: 'failed', detail: `变体 ${JSON.stringify(localeChecks)}` };

    dims.browser = { verdict: 'skipped', detail: playwright.error || '未执行浏览器视口检查', results: [] };
    if (!playwright.error) {
      const results = [];
      for (const viewport of [
        { name: 'desktop', width: 1280, height: 720 },
        { name: 'mobile', width: 390, height: 844 },
      ]) {
        try {
          const ctx = await playwright.browser.newContext({ viewport: { width: viewport.width, height: viewport.height } });
          const browserPage = await ctx.newPage();
          if (PROTECTED_FRONTEND.test(page.route)) {
            await browserPage.addInitScript(({ user, token, origin }) => {
              if (location.origin !== origin) return;
              localStorage.setItem('user_token', token);
              localStorage.setItem('userId', user._id);
              localStorage.setItem('user', JSON.stringify(user));
            }, { user: viewer.user, token: viewer.token, origin: stack.bases.frontend });
          }
          const inspected = await inspectPage(browserPage, url, 'h5-' + viewport.name);
          const expected = page.route === '/404' ? 404 : 200;
          const title = { '/content/[slug]': 'QC qc-help', '/fandom/[slug]': 'QC fandom-qc-article',
            '/fandom-article': 'QC fandom-qc-article' }[page.route];
          const statusOk = inspected.status === expected && !inspected.problems.length && !inspected.detail.brokenImages &&
            (!PROTECTED_FRONTEND.test(page.route) || inspected.detail.viewerVisible) &&
            (!['/watch', '/episodes/[slug]'].includes(page.route) || (inspected.detail.playing && inspected.detail.heading.includes('QC Series'))) &&
            (!title || inspected.detail.heading === title);
          results.push({
            problems: inspected.problems,
            finalPath: inspected.detail.finalPath, heading: inspected.detail.heading, screenshot: inspected.screenshot,
            viewport: viewport.name,
            status: inspected.status,
            horizontalOverflow: inspected.horizontalOverflow,
            accessibilityIssues: inspected.accessibilityIssues,
            a11ySamples: inspected.detail?.a11ySamples || null,
            ok: statusOk && !inspected.horizontalOverflow && inspected.accessibilityIssues === 0,
          });
          await ctx.close();
        } catch (error) {
          results.push({ viewport: viewport.name, ok: false, error: error.message });
        }
      }
      dims.browser = {
        verdict: results.length && results.every((item) => item.ok) ? 'passed' : 'failed',
        detail: results.map((item) => `${item.viewport}:${item.ok ? 'ok' : 'fail'}`).join(', '),
        results,
      };
    }

    const verdict = worstVerdict([dims.http, dims.ssr, dims.permission, dims.locale, dims.browser]);
    matrix.frontend.push({ route: page.route, file: page.file, dynamic, dims, verdict });
    tally(matrix.summary.frontend, verdict);
    tally(matrix.summary.total, verdict);
  }

  // ---- 后台逐页 ----
  for (const page of admin.pages) {
    const url = `${stack.bases.admin}${samples[page.route] || page.route}`;
    const unauth = await httpProbe(url);
    const meta = parseHtmlMeta(unauth.text);
    const dims = {};

    dims.http = classifyHttp(unauth, { notFoundRoute: false });
    dims.ssr = meta.ssr
      ? { verdict: 'passed', detail: 'SSR 标记存在' }
      : { verdict: 'skipped', detail: '未检出 SSR 标记' };
    const leaks = secretLeaks(unauth.text);
    dims.permission = leaks.length === 0
      ? { verdict: 'passed', detail: '未认证响应未泄漏密钥/凭据；接口级门控见 roles.noPermission' }
      : { verdict: 'failed', detail: `未认证 HTML 出现敏感模式：${leaks.join(', ')}` };

    dims.formSaveReadback = {
      verdict: 'skipped',
      detail: '页面巡检只读，关联用例单独执行并核验结果',
      evidence: ADMIN_FORM_EVIDENCE[page.route] || [],
    };

    dims.locale = { verdict: 'skipped', detail: '后台多语言由独立视觉矩阵检查' };

    dims.browser = { verdict: 'skipped', detail: playwright.error || '未执行浏览器视口检查', results: [] };
    if (!playwright.error) {
      const results = [];
      for (const viewport of [
        { name: 'desktop', width: 1280, height: 720 },
        { name: 'mobile', width: 390, height: 844 },
      ]) {
        try {
          const ctx = await playwright.browser.newContext({ viewport: { width: viewport.width, height: viewport.height } });
          const browserPage = await ctx.newPage();
          const accessPage = OPERATOR_ACCESS.has(page.route);
          if (!accessPage) {
            await browserPage.addInitScript(({ token, origin }) => {
              if (location.origin !== origin) return;
              sessionStorage.setItem('isAuth', 'true');
              localStorage.setItem('admin_token', token);
            }, { token: adminToken, origin: stack.bases.admin });
          }
          const inspected = await inspectPage(browserPage, url, 'admin-' + viewport.name);
          const target = { '/AuthCheck': '/dashboard', '/settingPage': '/setting' }[page.route] || page.route;
          const visible = accessPage ? Boolean(inspected.detail.heading) :
            page.route === '/changePassword' ? inspected.detail.passwordForm : inspected.detail.adminVisible;
          const reached = inspected.detail.finalPath === target && visible &&
            (!['/filmList', '/ViewShortVideo'].includes(page.route) || inspected.detail.seriesVisible);
          results.push({
            problems: inspected.problems,
            finalPath: inspected.detail.finalPath, heading: inspected.detail.heading, screenshot: inspected.screenshot,
            viewport: viewport.name,
            status: inspected.status,
            horizontalOverflow: inspected.horizontalOverflow,
            accessibilityIssues: inspected.accessibilityIssues,
            a11ySamples: inspected.detail?.a11ySamples || null,
            ok: reached && inspected.ok,
          });
          await ctx.close();
        } catch (error) {
          results.push({ viewport: viewport.name, ok: false, error: error.message });
        }
      }
      dims.browser = {
        verdict: results.length && results.every((item) => item.ok) ? 'passed' : 'failed',
        detail: results.map((item) => `${item.viewport}:${item.ok ? 'ok' : 'fail'}`).join(', '),
        results,
      };
    }

    const verdict = worstVerdict([dims.http, dims.ssr, dims.permission, dims.browser]);
    matrix.admin.push({ route: page.route, file: page.file, dims, verdict });
    tally(matrix.summary.admin, verdict);
    tally(matrix.summary.total, verdict);
  }

  if (playwright.browser) await playwright.browser.close().catch(() => {});

  // ---- 站点语言覆盖聚合：只遍历真实可路由的 locale 标签 ----
  let routableLocales = [];
  try {
    const localeModule = require(path.join(ROOT, 'frontend/lib/locale'));
    routableLocales = localeModule.getLocales();
  } catch {
    routableLocales = i18n.languages;
  }
  for (const lang of routableLocales) {
    const probe = await httpProbe(`${stack.bases.frontend}/${lang}`, 15000);
    const meta = parseHtmlMeta(probe.text);
    const rtlExpected = /^(ar|ur|fa|he)/.test(lang);
    const ok = probe.status === 200 && (!rtlExpected || meta.dir === 'rtl');
    matrix.locale.verdicts.push({
      lang,
      status: probe.status,
      htmlLang: meta.lang,
      dir: meta.dir,
      verdict: ok ? 'passed' : 'failed',
    });
  }
  matrix.locale.verdict = worstVerdict(matrix.locale.verdicts.map((item) => item.verdict));

  // 静态/写读维度单独汇总，不计入页面行为判定（避免把启发式缺关键词误判为失败）。
  matrix.summary.dimensions = {};
  for (const dimension of ['loading', 'error', 'empty', 'formSaveReadback']) {
    const summary = emptySummary();
    for (const item of [...matrix.frontend, ...matrix.admin]) {
      const dim = item.dims[dimension];
      if (dim) tally(summary, dim.verdict);
    }
    matrix.summary.dimensions[dimension] = summary;
  }

  return matrix;
}

// ===== 主流程 =====

async function main() {
  const startedAt = new Date().toISOString();
  const api = scanApiRoutes();
  const admin = scanAdmin();
  const frontend = scanFrontend();
  const i18n = scanI18n();

  const authStandaloneAdmin = ['/AuthCheck', '/Registration', '/forgotPassword', '/', '/login', '/reset-password'];
  const aliasAdminPages = ['/settingPage'];
  const adminSources = collectSourceFiles('admin');
  const referenceCounts = Object.fromEntries(
    admin.pages.map((page) => [page.route, countReferences(adminSources.filter((file) => file !== page.file), page.route)]),
  );
  const unmappedAdminPages = admin.pages
    .filter((page) => !admin.menuHrefs.includes(page.route))
    .map((page) => page.route)
    .filter((route) => !authStandaloneAdmin.includes(route))
    .filter((route) => !aliasAdminPages.includes(route));
  const orphanAdminPages = unmappedAdminPages.filter((route) => (referenceCounts[route] || 0) === 0);
  const endpointKeys = new Set(api.routes.map((endpoint) => `${endpoint.method} ${endpoint.path}`));
  const endpointPaths = new Set(api.routes.map((endpoint) => endpoint.path));

  const normalizeApi = (api) => (
    api.startsWith('/api/') ? api : (api.startsWith('/client/') || api.startsWith('/admin/') ? `/api${api}` : api)
  );
  const matchEndpoint = (api) => {
    const normalized = normalizeApi(api);
    if (endpointPaths.has(normalized)) return { mapped: true, methodAgnostic: true };
    // 拼接接口的常量前缀仅能证明存在候选路由。浏览器里另查实际请求的状态。
    if (normalized.endsWith('/')) {
      const candidates = [...endpointPaths].filter((candidate) => candidate.startsWith(normalized));
      if (candidates.length) return { mapped: true, dynamic: true, candidates };
      return { mapped: false, reason: 'unmatched-concatenated-prefix' };
    }
    const placeholderIndex = normalized.indexOf('${');
    if (placeholderIndex !== -1) {
      const literalPrefix = normalized.slice(0, placeholderIndex).replace(/\/$/, '');
      const candidates = [...endpointPaths].filter((candidate) => candidate === literalPrefix || candidate.startsWith(`${literalPrefix}/`));
      if (candidates.length) return { mapped: true, dynamic: true, candidates: candidates.slice(0, 5) };
      return { mapped: false, reason: 'dynamic-prefix-unmatched' };
    }
    const candidates = [...endpointPaths].filter((candidate) => candidate === normalized || candidate.startsWith(`${normalized}/`));
    if (candidates.length) return { mapped: true, methodAgnostic: false, candidates: candidates.slice(0, 5) };
    return { mapped: false, reason: 'no-endpoint' };
  };

  const findings = {
    deadMenus: admin.deadMenu,
    unmappedAdminPages,
    orphanAdminPages,
    referenceCounts,
    unmappedPageApis: [...admin.pages, ...frontend]
      .flatMap((page) => page.apis.map((api) => ({ file: page.file, route: page.route, api, ...matchEndpoint(api) })))
      .filter((entry) => !entry.mapped),
    adminPagesMissingLoading: admin.pages.filter((p) => !p.loading).map((p) => p.route),
    adminPagesMissingError: admin.pages.filter((p) => !p.error).map((p) => p.route),
    frontendPagesMissingLoading: frontend.filter((p) => !p.loading).map((p) => p.route),
    frontendPagesMissingError: frontend.filter((p) => !p.error).map((p) => p.route),
    i18nMissingKeys: i18n.missing,
    i18nVariableMismatches: i18n.variables,
  };

  const routePageMap = {
    schema: 'lumedrama-qc-route-page-map/v1',
    generatedAt: startedAt,
    apiMounts: api.mounts,
    apiEndpoints: api.routes,
    admin: admin.pages.map((page) => ({
      route: page.route,
      file: page.file,
      menuMapped: admin.menuHrefs.includes(page.route),
      referenceCount: referenceCounts[page.route] || 0,
      apis: page.apis,
    })),
    frontend: frontend.map((page) => ({ route: page.route, file: page.file, ssr: page.ssr, apis: page.apis })),
  };
  const pageApiMap = {
    schema: 'lumedrama-qc-page-api-map/v1',
    generatedAt: startedAt,
    pages: Object.fromEntries(
      [...admin.pages, ...frontend].map((page) => [page.file, {
        route: page.route,
        apis: page.apis.map((api) => ({ api, ...matchEndpoint(api) })),
        loading: page.loading,
        error: page.error,
        empty: page.empty,
      }]),
    ),
  };
  writeJson('tests/qc/route-page-map.json', routePageMap);
  writeJson('tests/qc/page-api-map.json', pageApiMap);

  let stack = null;
  const runtime = { skipped: false, reason: '', roles: null, browser: null, childLog: '' };
  if (!STATIC_ONLY) {
    try {
      stack = await bootStack();
      runtime.roles = await roleMatrix(stack);
      runtime.pageMatrix = await pageMatrix(stack, { admin, frontend, i18n });
      runtime.browser = QC_REQUIRE_BROWSER ? await browserMatrix(stack) : { skipped: true, reason: 'QC_REQUIRE_BROWSER=0', results: [] };
      runtime.childLog = String(stack.childLog('api') || '').slice(-4000);
    } catch (error) {
      runtime.skipped = true;
      runtime.reason = error.stack || error.message;
    } finally {
      if (stack) await stack.stop();
    }
  }

  const roleFailures = runtime.roles
    ? Object.entries(runtime.roles).filter(([, value]) => !value.ok).map(([role]) => role)
    : [];
  const browserFailures = runtime.browser && !runtime.browser.skipped
    ? runtime.browser.results.filter((item) => !item.ok).map((item) => `${item.viewport}:${item.url}`)
    : [];
  const matrixReport = runtime.pageMatrix || null;
  const pageMatrixFailed = matrixReport ? matrixReport.summary.total.failed : 0;
  const pageMatrixLocaleFailed = matrixReport ? matrixReport.locale.verdict === 'failed' : false;

  const report = {
    schema: 'lumedrama-qc-report/v1',
    generatedAt: new Date().toISOString(),
    staticOnly: STATIC_ONLY,
    counts: {
      apiMounts: api.mounts.length,
      apiEndpoints: endpointKeys.size,
      adminPages: admin.pages.length,
      frontendPages: frontend.length,
      i18nLanguages: i18n.languages.length,
      unmappedPageApis: findings.unmappedPageApis.length,
    },
    i18n,
    findings,
    runtime: {
      skipped: runtime.skipped || (!STATIC_ONLY && !runtime.roles && Boolean(runtime.browser?.skipped)),
      reason: runtime.reason || runtime.browser?.reason || '',
      roles: runtime.roles,
      browserSkipped: runtime.browser?.skipped || false,
      browserReason: runtime.browser?.reason || '',
      browserResults: runtime.browser?.results || [],
      pageMatrix: matrixReport,
      failures: { roles: roleFailures, browser: browserFailures, pageMatrix: pageMatrixFailed, pageMatrixLocale: pageMatrixLocaleFailed },
    },
    ok:
      admin.deadMenu.length === 0 &&
      orphanAdminPages.length === 0 &&
      findings.unmappedPageApis.length === 0 &&
      Object.keys(i18n.missing).length === 0 && Object.keys(i18n.variables).length === 0 &&
      (STATIC_ONLY || (Boolean(runtime.roles) && roleFailures.length === 0)) &&
      (STATIC_ONLY || (matrixReport && matrixReport.summary.total.passed === admin.pages.length + frontend.length &&
        pageMatrixFailed === 0 && !pageMatrixLocaleFailed)) &&
      (STATIC_ONLY || !QC_REQUIRE_BROWSER || (runtime.browser && !runtime.browser.skipped && browserFailures.length === 0)),
  };

  writeJson('tests/qc/qc-report.json', report);
  process.stdout.write(`${JSON.stringify({
    ok: report.ok,
    counts: report.counts,
    findings,
    roles: runtime.roles,
    browserSkipped: report.runtime.browserSkipped,
    browserReason: report.runtime.browserReason,
    browserFailures,
    browserChecked: (runtime.browser?.results || []).length,
    pageMatrixSummary: matrixReport ? matrixReport.summary : null,
    report: 'tests/qc/qc-report.json',
  }, null, 2)}\n`);
  if (runtime.reason) process.stderr.write(`[qc] runtime: ${runtime.reason}\n`);
  process.exitCode = report.ok ? 0 : 1;
}

main().catch((error) => {
  process.stderr.write(`[qc] fatal: ${error.stack || error.message}\n`);
  process.exitCode = 1;
});
