'use strict';

/**
 * L46 归因前端契约（静态扫描 + 纯逻辑核对）。
 *
 * 说明：lib/analytics.js 为 ESM 且直接依赖浏览器存储，本测试用源码契约扫描 +
 * 与 consent/api 的对账断言覆盖关键口径，运行行为由 api/test/attribution.test.js
 * 的集成用例（真实 HTTP）验证。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const API_ROOT = path.resolve(ROOT, '..', 'api');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const analyticsSrc = read('lib/analytics.js');
const consentSrc = read('lib/consent.js');
const localeSrc = read('lib/locale.js');
const clientRouteSrc = fs.readFileSync(
  path.join(API_ROOT, 'routes', 'client', 'attribution.js'),
  'utf8'
);
const attributionModelSrc = fs.readFileSync(
  path.join(API_ROOT, 'models', 'AttributionEvent.js'),
  'utf8'
);
const attributionServiceSrc = fs.readFileSync(
  path.join(API_ROOT, 'services', 'attribution.js'),
  'utf8'
);

const CLIENT_TYPES = ['landing', 'retention', 'detail', 'play', 'paywall', 'unlock', 'order'];
const SERVER_TYPES = [...CLIENT_TYPES, 'server_success', 'refund'];

test('L46 前端事件类型与服务端登记一一对应（服务端多两个转化类型）', () => {
  for (const type of CLIENT_TYPES) {
    assert.match(analyticsSrc, new RegExp(`'${type}'`), `缺少前端事件类型 ${type}`);
  }
  for (const type of SERVER_TYPES) {
    assert.match(attributionModelSrc, new RegExp(`'${type}'`), `模型未登记 ${type}`);
  }
});

test('L46 分析用途未授权时不得采集/上报', () => {
  assert.match(consentSrc, /export function isPurposeGranted/);
  assert.match(analyticsSrc, /isPurposeGranted\('analytics'/);
  // L83 起统一走 granted(region) 门：trackAnalytics/captureChannel/flush 均先过门；
  // L97：存储不可持久化时该门必须失败关闭。
  assert.match(
    analyticsSrc,
    /function granted\(regionInput\) \{\s*if \(!canPersistState\(\)\) return false;\s*return isPurposeGranted\('analytics', regionInput\);\s*\}/
  );
  assert.match(analyticsSrc, /if \(!granted\(region\)\) return null;/);
});

test('L46 事件带幂等 ID 且失败入队补发', () => {
  assert.match(analyticsSrc, /eventId/);
  assert.match(analyticsSrc, /flushAnalyticsQueue/);
  // L83 起队列按账号分桶：QUEUE_PREFIX + queueKey(bucket)
  assert.match(analyticsSrc, /QUEUE_PREFIX/);
  assert.match(analyticsSrc, /function queueKey\(/);
  // 同一 eventId 不重复入队
  assert.match(analyticsSrc, /item\.eventId === event\.eventId/);
});

test('L46 客户端路由只接受浏览器事件，拒绝服务端转化类型', () => {
  assert.match(clientRouteSrc, /new Set\(AttributionEvent\.CLIENT_TYPES\)/);
  assert.match(clientRouteSrc, /if \(!CLIENT_TYPES\.has\(body\.type\)\)/);
  const block = attributionModelSrc.match(/const CLIENT_TYPES = \[([^\]]*)\]/s);
  assert.ok(block, '找不到 CLIENT_TYPES 清单');
  const listed = [...block[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
  assert.deepEqual(
    [...listed].sort(),
    [...CLIENT_TYPES].sort(),
    '客户端可上报类型必须与登记一致'
  );
});

test('L46 埋点接入落地/播放/付费墙/下单', () => {
  assert.match(read('pages/_app.js'), /initAnalytics/);
  assert.match(read('pages/series/[id].js'), /trackAnalytics\('detail'/);
  assert.match(read('pages/for-you.js'), /trackAnalytics\('play'/);
  const episode = read('pages/episodes/[slug].js');
  assert.equal((episode.match(/if \(res\.data\?\.newlyUnlocked\) void trackAnalytics\('unlock'\)/g) || []).length, 2);
  assert.match(episode, /trackAnalytics\('play'/);
  assert.match(episode, /trackAnalytics\('paywall'/);
  assert.match(read('pages/shopping.js'), /trackOrderEvent\(orderId\)/);
  const vip = read('pages/account/vip.js');
  const orderTracks = vip.match(/trackOrderEvent\(orderId\)/g) || [];
  assert.ok(orderTracks.length >= 2, 'VIP 页两处下单都要上报');
});

test('L83 载荷统一为白名单字段且 ts 只由服务端写入', () => {
  const body = analyticsSrc.match(/function toPayload\(item\) \{([\s\S]*?)\n\}/);
  assert.ok(body, '找不到 toPayload');
  for (const key of ['eventId', 'type', 'channel']) {
    assert.ok(body[1].includes(key), `toPayload 必须保留 ${key}`);
  }
  assert.ok(!/\bts\b/.test(body[1]), '客户端载荷不得包含时间来源字段');

  const allowed = clientRouteSrc.match(/ALLOWED_KEYS = \[([^\]]*)\]/);
  assert.ok(allowed, '找不到 ALLOWED_KEYS');
  assert.ok(!/'ts'/.test(allowed[1]), '客户端路由不得接受 ts');

  const recordArgs = attributionServiceSrc.match(/async function recordEvent\(\{([\s\S]*?)\}\)/);
  assert.ok(recordArgs, '找不到 recordEvent 签名');
  assert.ok(!/\bts\b/.test(recordArgs[1]), 'recordEvent 不得接收客户端时间');

  assert.match(
    attributionModelSrc,
    /ts: \{ type: Date, default: Date\.now \}/,
    'ts 必须由模型默认生成'
  );
});

test('L83 队列按账号分桶、TTL 过期不复活且失败分类明确', () => {
  assert.match(analyticsSrc, /ownerBucket/, '队列条目必须带账号桶标记');
  assert.match(analyticsSrc, /MAX_QUEUE_AGE_MS/, '必须有队列 TTL');
  assert.match(analyticsSrc, /item\.attempts < MAX_ATTEMPTS/, '必须限制尝试次数');
  assert.match(
    analyticsSrc,
    /item\.ownerBucket !== accountBucket\(\)/,
    '不得跨账号桶补发'
  );
  assert.match(analyticsSrc, /res\.status === 429/, '限流必须留队');
  assert.match(analyticsSrc, />=\s*500/, '服务端故障必须留队');
  assert.match(analyticsSrc, /return 'dropped'/, '不可恢复错误必须丢弃');
});

test('L83 撤回即清非必要状态并注册同意变更监听', () => {
  assert.match(consentSrc, /export function setConsentChangeHandler/);
  assert.match(consentSrc, /notifyConsentChange\(record\)/);
  assert.match(analyticsSrc, /setConsentChangeHandler\(/);
  assert.match(analyticsSrc, /clearAnalyticsState\(\)/);
});

test('L97 地区分档与同页授权恢复契约', () => {
  // 地区三档：opt-in / default / unknown，未知保守关闭
  assert.match(consentSrc, /export const OPT_IN_ANALYTICS_REGIONS = new Set\(/);
  assert.match(consentSrc, /export const KNOWN_REGIONS = new Set\(/);
  assert.match(consentSrc, /export function regionRule\(/);
  assert.match(consentSrc, /export function defaultPurposes\(/);
  assert.match(consentSrc, /regionRule\(regionInput\) === 'default'/);
  // 面板按市场地区取值，不按界面语言推导
  assert.match(
    read('components/ConsentSettings.js'),
    /resolvePurposes\(resolveRegionFromWindow\(\)\)/
  );
  assert.match(read('components/ConsentSettings.js'), /region: resolveRegionFromWindow\(\)/);
  // 同页授权恢复 + 会话单次启动 + 存储探测失败关闭
  assert.match(analyticsSrc, /export async function resumeAnalyticsAfterConsent\(/);
  assert.match(analyticsSrc, /if \(sessionStarted\) return;/);
  assert.match(analyticsSrc, /await trackSessionEvents\(\);/);
  assert.match(analyticsSrc, /function canPersistState\(\)/);
});

test('L83/L95 凭证路径过滤与 next.config 安全头共用唯一口径', () => {
  // L95：识别逻辑集中在 locale.js（默认语言 + 标准标签/旧别名前缀），
  // analytics.js 不得再维护独立清单。
  assert.match(localeSrc, /const CREDENTIAL_PATHNAMES = \['\/verify-email', '\/reset-password'\]/);
  assert.match(localeSrc, /function isCredentialPathname\(/);
  assert.match(localeSrc, /^\s*isCredentialPathname,$/m);
  assert.match(localeSrc, /a-z]\{2,3\}/, '前缀需覆盖旧别名 zht 等三位主语言');
  assert.match(analyticsSrc, /locale\.isCredentialPathname\(window\.location\.pathname\)/);
  assert.doesNotMatch(analyticsSrc, /const CREDENTIAL_PATHS/);
});
