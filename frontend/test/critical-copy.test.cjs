'use strict';

/**
 * L35 结算/账户/钱包关键路径文案契约。
 *
 * 覆盖任务三步：
 *  ① API 稳定错误码 → 前端错误码到 i18n 文案映射（errorCopy + api/lib/client-errors 对账）；
 *  ② 狭长文案 / 日期 / 金额 / 时区 / 复数 / RTL 按关键路径覆盖；
 *  ③ 后台按实际运营语言启用（zh/en 词典一致、切换项由词典派生）。
 *
 * 静态扫描只针对已登记的关键文件，且先剔除注释，避免把注释里的中文当成可见文案。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const CRITICAL_FILES = [
  'pages/shopping.js',
  'pages/account/vip.js',
  'pages/account/wallet.js',
  'pages/rewards.js',
  'components/Footer.js',
  'components/LoginModal.js',
  'components/AuthModal.js',
];

// 剔除注释但保留字符串/模板字面量内容（状态机，避免误伤 URL 与正则）。
function stripComments(src) {
  let out = '';
  let i = 0;
  let state = 'code';
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (state === 'code') {
      if (c === '/' && n === '/') { state = 'line'; i += 2; out += ' '; continue; }
      if (c === '/' && n === '*') { state = 'block'; i += 2; out += ' '; continue; }
      if (c === "'" || c === '"' || c === '`') { state = c; out += c; i += 1; continue; }
      out += c; i += 1; continue;
    }
    if (state === 'line') {
      if (c === '\n') { state = 'code'; out += '\n'; }
      i += 1; continue;
    }
    if (state === 'block') {
      if (c === '*' && n === '/') { state = 'code'; i += 2; out += ' '; }
      else { if (c === '\n') out += '\n'; i += 1; }
      continue;
    }
    if (c === '\\') { out += c + (n || ''); i += 2; continue; }
    if (c === state) state = 'code';
    out += c; i += 1;
  }
  return out;
}

function flattenDict(obj, prefix = '', out = {}) {
  for (const key of Object.keys(obj)) {
    const value = obj[key];
    if (value && typeof value === 'object') flattenDict(value, `${prefix}${key}.`, out);
    else out[`${prefix}${key}`] = value;
  }
  return out;
}

const i18nData = require('../lib/i18nData.json');
const EN = flattenDict(i18nData.en);
const ZH = flattenDict(i18nData.zh);

function usedStaticKeys(rel) {
  const src = read(rel);
  const keys = new Set();
  for (const m of src.matchAll(/\bt\(\s*(['"])([A-Za-z0-9_.]+)\1\s*[,)]/g)) keys.add(m[2]);
  return [...keys];
}

function findMissingLangKeys(sourceRel, dict) {
  return usedStaticKeys(sourceRel).filter((key) => !(key in dict));
}

// ===== ② 文案 / 金额 =====

test('关键路径源码（剔注释后）无中文可见文案', () => {
  for (const rel of CRITICAL_FILES) {
    const stripped = stripComments(read(rel));
    const hits = stripped.match(/[\u3400-\u9fff]/g);
    assert.equal(hits, null, `${rel} 仍含中文可见文案：${(hits || []).slice(0, 8).join('')}`);
  }
});

test('关键路径 t() 全部命中首发英文词库（未知键为 0）', () => {
  for (const rel of CRITICAL_FILES) {
    assert.deepEqual(findMissingLangKeys(rel, EN), [], `${rel} 存在未知键`);
  }
});

test('结算摘要不得硬编码币种符号或英文金额句式', () => {
  const shopping = stripComments(read('pages/shopping.js'));
  assert.doesNotMatch(shopping, /Pay\s+\$\{effPrice/, '仍在 JSX 写死 “Pay $…”');
  assert.doesNotMatch(shopping, /VIP\s*—\s*\$/, '仍在 JSX 写死 “VIP — $…”');
  // 币种符号只允许来自站点设置（fmt/formatMoney），不允许字面量紧贴数字。
  for (const rel of ['pages/shopping.js', 'pages/account/vip.js']) {
    const src = stripComments(read(rel));
    const bad = src.split('\n').map((line, i) => ({ line: i + 1, text: line.trim() }))
      .filter(({ text }) => /(?:US\$|¥|€|£|\$)\s*\d/.test(text));
    assert.deepEqual(bad, [], `${rel} 存在字面金额`);
  }
});

test('结算页摘要走共享 i18n 文案与站点币种口径', () => {
  const shopping = read('pages/shopping.js');
  const vip = read('pages/account/vip.js');
  for (const key of ['shopping.coinCheckoutTitle', 'shopping.coinCheckoutCta', 'vip.checkoutSummary']) {
    assert.ok(EN[key], `缺少英文文案 ${key}`);
    assert.ok(ZH[key], `缺少中文文案 ${key}`);
    assert.match(shopping, new RegExp(key.replace('.', '\\.')), `shopping.js 未使用 ${key}`);
  }
  // L69：金币摘要改走地区报价口径（fmtPlan 优先 amountMinor/offerAmountMinor + 行内币种），
  // 旧契约「走共享格式化」保留并升级为覆盖标题、CTA 与支付币种三处。
  assert.match(shopping, /shopping\.coinCheckoutTitle'[^}]*amount:\s*fmtPlan\(selectedCoin,\s*siteCur\)/, '金币结算标题金额未走 fmtPlan()');
  assert.match(shopping, /shopping\.coinCheckoutCta',?\s*\{\s*amount:\s*fmtPlan\(selectedCoin,\s*siteCur\)/, '金币结算 CTA 金额未走 fmtPlan()');
  assert.match(shopping, /currency:\s*planCurrencyCode\(selectedCoin,\s*siteCur\)/, '金币支付币种未走 planCurrencyCode()');
  // L69 真机抽检补强：缺报价/已撤销市场返回 available=false 的方案行必须在前端装载时过滤，
  // 否则会回退站点主单位价格并显示伪造金额（VN 缺 VIP 报价时实测出现 VND 0）。
  assert.equal(
    (shopping.match(/\.filter\(\(p\) => p\.available !== false\)/g) || []).length,
    2,
    'shopping 页未同时过滤会员与金币方案中的 available=false'
  );
  assert.equal(
    (vip.match(/\.filter\(\(p\) => p\.available !== false\)/g) || []).length,
    2,
    'vip 页未同时过滤会员与金币方案中的 available=false'
  );
});

test('登录/支付错误兜底不得落地英文硬编码', () => {
  const files = {
    'components/LoginModal.js': [/Login failed/, /Guest login failed/],
    'components/AuthModal.js': [/>\s*or\s*</],
    'pages/shopping.js': [/'Payment failed'/, /Stripe is unavailable/, /'VIP activated!'/],
    'pages/account/vip.js': [/'Payment failed'/, /Stripe is unavailable/],
  };
  for (const [rel, patterns] of Object.entries(files)) {
    const src = stripComments(read(rel));
    for (const pattern of patterns) {
      assert.doesNotMatch(src, pattern, `${rel} 仍有硬编码兜底 ${pattern}`);
    }
  }
});

// ===== ① 错误码 → 文案 =====

test('api 稳定错误码与前端错误码映射一一对应', () => {
  const apiErrors = require('../../api/lib/client-errors.js');
  const { ERROR_CODE_KEYS } = require('../lib/errorCopy.js');
  assert.ok(apiErrors.CODES && Object.keys(apiErrors.CODES).length >= 15, 'API 错误码不足');
  for (const code of Object.values(apiErrors.CODES)) {
    assert.ok(ERROR_CODE_KEYS[code], `前端缺少错误码文案映射 ${code}`);
    assert.ok(EN[ERROR_CODE_KEYS[code]], `英文词库缺少 ${code} → ${ERROR_CODE_KEYS[code]}`);
    assert.ok(ZH[ERROR_CODE_KEYS[code]], `中文词库缺少 ${code} → ${ERROR_CODE_KEYS[code]}`);
  }
});

test('errorText 优先使用错误码文案，缺失时回退服务端消息', () => {
  const { errorText } = require('../lib/errorCopy.js');
  const t = (key) => ({ 'common.errorInvalidCredentials': '邮箱或密码不正确' }[key] || key);
  assert.equal(errorText({ code: 'INVALID_CREDENTIALS', message: 'Oops ! Invalid details!' }, t), '邮箱或密码不正确');
  assert.equal(errorText({ message: 'keep me' }, t), 'keep me');
  assert.equal(errorText({}, t), 'common.tryAgain');
});

// ===== ② 日期 / 时区 / 复数 / RTL =====

test('共享日期格式化：按语言与时区本地化，非法值返回占位符', () => {
  const { formatDateTime } = require('../lib/datetime.js');
  const instant = '2026-12-10T01:25:00.000Z';
  const utc = formatDateTime(instant, { lang: 'en', timeZone: 'UTC' });
  const tokyo = formatDateTime(instant, { lang: 'en', timeZone: 'Asia/Tokyo' });
  assert.match(utc, /2026/, '英文格式缺少年份');
  assert.match(tokyo, /10:25/, `东京时区未生效：${tokyo}`);
  assert.notEqual(utc, tokyo, '不同时区输出相同');
  assert.equal(formatDateTime('not-a-date', { lang: 'en' }), '—');
  assert.doesNotThrow(() => formatDateTime(instant, { lang: 'ar-SA', timeZone: 'Asia/Riyadh' }));
});

test('钱包历史日期使用共享格式化，不裸调 toLocaleString()', () => {
  const wallet = stripComments(read('pages/account/wallet.js'));
  assert.doesNotMatch(wallet, /\.toLocaleString\(\s*\)/, '钱包仍使用无语言参数的 toLocaleString()');
  assert.match(wallet, /formatDateTime/, '钱包未接入共享日期格式化');
});

test('复数与狭长文案关键键在 en/zh 成对且变量渲染正确', () => {
  const pairs = [
    ['vip.unitMonths', { n: 3 }],
    ['vip.monthsPlan', { n: 3 }],
    ['shopping.approxMonth', { price: 'US$0.83' }],
    ['auth.signInDesc', {}],
  ];
  // i18n.js 为 ESM（含 JSON import），此处直接用词库渲染，口径与 translate() 一致。
  const render = (dict, key, vars = {}) => {
    let text = flattenDict(dict);
    const value = text[key];
    if (value == null) return value;
    return String(value).replace(/\{([A-Za-z0-9_]+)\}/g, (m, k) => (vars[k] != null ? vars[k] : m));
  };
  for (const [key, vars] of pairs) {
    const en = render(i18nData.en, key, vars);
    const zh = render(i18nData.zh, key, vars);
    assert.ok(en && en !== key, `en 缺 ${key}`);
    assert.ok(zh && zh !== key, `zh 缺 ${key}`);
    for (const value of Object.values(vars)) {
      assert.ok(en.includes(String(value)), `en ${key} 未替换变量 ${value}`);
      assert.ok(zh.includes(String(value)), `zh ${key} 未替换变量 ${value}`);
    }
    assert.doesNotMatch(en, /\{[A-Za-z0-9_]+\}/, `en ${key} 残留占位符`);
    assert.doesNotMatch(zh, /\{[A-Za-z0-9_]+\}/, `zh ${key} 残留占位符`);
  }
  assert.ok(EN['auth.signInDesc'].length >= 40, '狭长登录说明应有完整文案');
  assert.ok(ZH['auth.signInDesc'].length >= 12, '狭长登录说明应有完整中文文案');
});

test('RTL：语言表只把 ar/ur 标为 rtl，_document 注入 dir', () => {
  const { LANGS, getLangDir } = require('../lib/locale.js');
  const rtlTags = LANGS.filter((l) => l.rtl).map((l) => l.code).sort();
  assert.deepEqual(rtlTags, ['ar', 'ur']);
  assert.equal(getLangDir('ar-SA'), 'rtl');
  assert.equal(getLangDir('zh-CN'), 'ltr');
  const document = read('pages/_document.js');
  assert.match(document, /dir=\{getLangDir\(tag\)\}/, '_document 未按语言注入 dir');
});

// ===== ③ 后台实际运营语言 =====

test('后台 zh/en 词典键集一致且非空', async () => {
  const { pathToFileURL } = require('node:url');
  const mod = await import(pathToFileURL(path.resolve(ROOT, '../admin/lib/i18n.js')).href);
  const zh = flattenDict(mod.i18n.zh);
  const en = flattenDict(mod.i18n.en);
  assert.ok(Object.keys(zh).length > 100, '后台中文词库过小');
  assert.deepEqual(Object.keys(zh).filter((k) => !(k in en)), []);
  assert.deepEqual(Object.keys(en).filter((k) => !(k in zh)), []);
});

test('登录和后台从同一目录生成语言菜单，每个可选语言都能加载真实词典', async () => {
  const { pathToFileURL } = require('node:url');
  const mod = await import(pathToFileURL(path.resolve(ROOT, '../admin/lib/i18n.js')).href);
  for (const file of ['Layout', 'OperatorAccess']) {
    const layout = read('../admin/components/' + file + '.js');
    assert.match(layout, /operatorLanguages\.map\(/);
    assert.doesNotMatch(layout, /<option value="en">EN<\/option>/);
  }
  assert.equal(await mod.loadLanguage('unknown'), false);
  const tags = require('../lib/locale').FEATURED_LOCALES;
  assert.deepEqual(mod.operatorLanguages.map((item) => item.tag), tags);
  for (const { code } of mod.operatorLanguages) {
    assert.equal(await mod.loadLanguage(code), true);
    const actual = flattenDict(mod.i18n[code]);
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(flattenDict(mod.i18n.en)).sort());
    if (code !== 'en') {
      assert.notEqual(actual['sidebar.dashboard'], mod.i18n.en.sidebar.dashboard);
      assert.notEqual(mod.uiText(code, '登录运营后台', 'Operator sign in'), 'Operator sign in');
    }
  }
});

test('重点市场的登录、取消、播放、确认付款文案与实际动作一致', () => {
  const actions = {
    zh: ['登录', '取消', '立即播放', '确认付款'],
    en: ['Sign in', 'Cancel', 'Play Now', 'Confirm payment'],
    ja: ['ログイン', 'キャンセル', '今すぐ再生', '支払いを確定'],
    ko: ['로그인', '취소', '지금 재생', '결제 확인'],
    id: ['Masuk', 'Batal', 'Putar sekarang', 'Konfirmasi pembayaran'],
    vi: ['Đăng nhập', 'Hủy', 'Phát ngay', 'Xác nhận thanh toán'],
    pt: ['Entrar', 'Cancelar', 'Assistir agora', 'Confirmar pagamento'],
    es: ['Iniciar sesión', 'Cancelar', 'Ver ahora', 'Confirmar pago'],
  };
  for (const [lang, expected] of Object.entries(actions)) {
    const d = i18nData[lang];
    assert.deepEqual([d.nav.signIn, d.common.cancel, d.home.playNow, d.vip.subscribe], expected, lang);
  }
  for (const [k, value] of Object.entries(i18nData.ja.seriesDetail)) {
    assert.notEqual(value, i18nData.en.seriesDetail[k], k);
  }
});


test('各语言保留支付和身份提供商名称，加载、提现和解锁动作不串用', () => {
  for (const [code, lang] of Object.entries(i18nData)) {
    assert.match(lang.auth.continueGoogle, /Google/, code);
    assert.match(lang.vip.payStripe, /Stripe/, code);
    assert.doesNotMatch(lang.shopping.coinPackages, /Apple|苹果|蘋果/i, code);
    assert.notEqual(lang.common.loading, lang.common.comingSoon, code);
    assert.notEqual(lang.episode.unlockNow, lang.episode.autoUnlockNext, code);
    assert.notEqual(lang.wallet.title, lang.wallet.pay, code);
    assert.doesNotMatch(JSON.stringify(lang), /\?{4,}|\uFFFD/, code);
  }
});
