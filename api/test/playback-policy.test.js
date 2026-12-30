'use strict';

// L75：测试库守卫（先于库名常量初始化）。
const { resolveTestMongoUri, connectTestMongoose, testDatabaseReady } = require('./helpers/test-db');

/**
 * L20 建立剧集和视频服务端权限判断（回归）。
 *
 * 验收：免费与已授权观众可观看，失效和无权请求得到统一状态；所有列表的媒体字段符合 API 合同。
 * 服务层 playback-policy.js 统一：发布窗口、地区期限、试看、付费解锁、VIP 到期，
 * 并为单集投影与媒体凭证签发提供唯一口径。本文件覆盖单元判断 + 路由复用两点：
 *  - resolvePlayback/projectVideo 的状态机与优先级；
 *  - loadMovieSeriesVideosForUser / getVideosGroupedByMovieSeries / 付费入口按授权投影；
 *  - getWatchHistory 历史条目不再泄露已失权媒体的地址。
 * 「私有存储强制与凭证消费」由 L21/L22 落地，本任务只定义签发接口并验证其不可伪造。
 */

const test = require('node:test');
const assert = require('node:assert');
const { startTestApi, stopTestApiAndDropDb } = require('./helpers/selfboot-api');
const crypto = require('node:crypto');

const SELF_BOOT = process.env.PLAYBACK_POLICY_SELF_BOOT === '1';
const PORT = Number(process.env.PLAYBACK_PORT || 18121);
const BASE = `http://127.0.0.1:${PORT}`;
const CLIENT_KEY = process.env.PLAYBACK_CLIENT_KEY || 'l20-playback-client-key';
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l20_playback', 'PLAYBACK_MONGO_URI');
const MEDIA_SECRET = process.env.PLAYBACK_MEDIA_SECRET || 'l20-media-secret-0123456789abcdef';

const User = require('../models/User');
const Setting = require('../models/Setting');
const MovieSeries = require('../models/MovieSeries');
const ShortVideo = require('../models/ShortVideo');
const UnlockHistory = require('../models/UnlockHistory');
const CoinHistory = require('../models/CoinHistory');
const WatchHistory = require('../models/WatchHistory');

const {
  PLAYBACK_STATUS,
  MEDIA_CREDENTIAL_TTL_MS,
  isVipActive,
  resolvePlayback,
  projectVideo,
  issueMediaCredential,
  verifyMediaCredential,
} = require('../services/playback-policy');

let child;
let conn;

function clientHeaders(token) {
  return token
    ? { key: CLIENT_KEY, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
    : { key: CLIENT_KEY, 'Content-Type': 'application/json' };
}

async function register(email) {
  const res = await fetch(`${BASE}/api/client/user/loginOrSignUp`, {
    method: 'POST',
    headers: clientHeaders(),
    body: JSON.stringify({ name: 'Playback User', email, password: 'test-password-123' }),
  });
  return { status: res.status, body: await res.json() };
}

function uniqueEmail(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.test`;
}

function video(overrides = {}) {
  return {
    _id: 'a'.repeat(24),
    episodeNumber: 1,
    videoImage: '/img.jpg',
    videoUrl: '/video.mp4',
    duration: 10,
    coin: 10,
    isLocked: true,
    totalLikes: 0,
    releaseDate: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

// ---------- 单元：状态机 ----------

test('VIP 状态：无计划/过期/有效', () => {
  const now = new Date('2026-12-09T00:00:00Z');
  assert.equal(isVipActive(null, now), false);
  assert.equal(isVipActive({}, now), false);
  assert.equal(isVipActive({ plan: 'vip', planExpiry: new Date('2026-12-08T23:59:59Z') }, now), false);
  assert.equal(isVipActive({ plan: 'vip', planExpiry: new Date('2026-12-10T00:00:00Z') }, now), true);
});

test('发布窗口：未开始/已结束/区间内；缺省视为已发布', () => {
  const now = new Date('2026-12-09T00:00:00Z');
  const base = { user: null, series: null, setting: {}, unlockedVideoIds: [] };
  assert.equal(
    resolvePlayback({ ...base, video: video({ publishStart: new Date('2026-12-10T00:00:00Z') }), now }).status,
    PLAYBACK_STATUS.UNPUBLISHED
  );
  assert.equal(
    resolvePlayback({ ...base, video: video({ publishEnd: new Date('2026-12-08T00:00:00Z') }), now }).status,
    PLAYBACK_STATUS.UNPUBLISHED
  );
  assert.equal(
    resolvePlayback({
      ...base,
      video: video({ publishStart: new Date('2026-12-01T00:00:00Z'), publishEnd: new Date('2026-12-31T00:00:00Z') }),
      now,
    }).status,
    PLAYBACK_STATUS.FREE_PREVIEW
  );
  assert.equal(resolvePlayback({ ...base, video: video(), now }).status, PLAYBACK_STATUS.FREE_PREVIEW);
});

test('地区期限：限制清单命中/拒绝/缺失一律拒绝（限制存在时保守）', () => {
  const now = new Date('2026-12-09T00:00:00Z');
  const base = { user: null, series: null, setting: {}, unlockedVideoIds: [], now };
  const v = video({ regions: ['US', 'JP'] });
  assert.equal(resolvePlayback({ ...base, video: v, region: 'us' }).canWatch, true);
  assert.equal(
    resolvePlayback({ ...base, video: v, region: 'BR' }).status,
    PLAYBACK_STATUS.REGION_BLOCKED
  );
  // 声明了地区限制但调用方无法给出地区：不得放行
  assert.equal(
    resolvePlayback({ ...base, video: v, region: null }).status,
    PLAYBACK_STATUS.REGION_BLOCKED
  );
  // 未声明限制时不影响原有判断
  assert.equal(resolvePlayback({ ...base, video: video(), region: null }).status, PLAYBACK_STATUS.FREE_PREVIEW);
});

test('VIP 门槛：整剧会员专享对非 VIP 一律拒绝且清空地址；VIP 放行', () => {
  const now = new Date('2026-12-09T00:00:00Z');
  const base = {
    video: video({ episodeNumber: 3 }),
    series: { vipUnlock: true },
    setting: { freeEpisodesForNonVip: 2 },
    unlockedVideoIds: [],
    now,
  };
  const denied = resolvePlayback({ ...base, user: null });
  assert.equal(denied.status, PLAYBACK_STATUS.VIP_REQUIRED);
  assert.equal(denied.canWatch, false);
  assert.equal(denied.isLocked, true);
  assert.equal(denied.videoUrl, '');
  const allowed = resolvePlayback({
    ...base,
    user: { id: 'u1', plan: 'vip', planExpiry: new Date('2027-01-01T00:00:00Z') },
  });
  assert.equal(allowed.canWatch, true);
  assert.equal(allowed.videoUrl, '/video.mp4');
});

test('整剧会员专属同时限制非会员的免费集和已解锁集，关闭后恢复单集规则', () => {
  for (const source of [
    { video: video({ isLocked: false }), unlockedVideoIds: [] },
    { video: video({ episodeNumber: 5 }), unlockedVideoIds: ['a'.repeat(24)] },
  ]) {
    const base = { ...source, user: { plan: '' }, now: new Date('2026-12-09T00:00:00Z') };
    const restricted = resolvePlayback({ ...base, series: { vipUnlock: true } });
    assert.equal(restricted.status, PLAYBACK_STATUS.VIP_REQUIRED);
    assert.equal(restricted.videoUrl, '');
    assert.equal(resolvePlayback({ ...base, series: { vipUnlock: false } }).canWatch, true);
  }
});

test('优先级：未发布 > 地区 > VIP 门槛；已解锁/免费/VIP 先于付费墙', () => {
  const now = new Date('2026-12-09T00:00:00Z');
  const setting = { freeEpisodesForNonVip: 2 };
  const series = { vipUnlock: true };
  // 未发布优先于地区
  assert.equal(
    resolvePlayback({
      video: video({ publishStart: new Date('2027-01-01T00:00:00Z'), regions: ['US'] }),
      series,
      user: null,
      setting,
      unlockedVideoIds: [],
      region: 'BR',
      now,
    }).status,
    PLAYBACK_STATUS.UNPUBLISHED
  );
  // 已解锁的剧集仍须符合地区限制。
  const unlocked = resolvePlayback({
    video: video({ _id: 'b'.repeat(24), episodeNumber: 5, regions: ['US'] }),
    series,
    user: null,
    setting,
    unlockedVideoIds: ['b'.repeat(24)],
    region: 'BR',
    now,
  });
  assert.equal(unlocked.status, PLAYBACK_STATUS.REGION_BLOCKED, '地区限制仍优先于已解锁');
  // raw isLocked=false 的免费集
  assert.equal(
    resolvePlayback({
      video: video({ episodeNumber: 5, isLocked: false }),
      series: null,
      user: null,
      setting,
      unlockedVideoIds: [],
      now,
    }).canWatch,
    true
  );
});

test('试看与付费墙：默认前 2 集免费，第 3 集锁定且地址为空', () => {
  const now = new Date('2026-12-09T00:00:00Z');
  const setting = { freeEpisodesForNonVip: 2 };
  const base = { user: null, series: null, setting, unlockedVideoIds: [], now };
  for (const n of [1, 2]) {
    const r = resolvePlayback({ ...base, video: video({ episodeNumber: n }) });
    assert.equal(r.status, PLAYBACK_STATUS.FREE_PREVIEW);
    assert.equal(r.isLocked, false);
    assert.equal(r.videoUrl, '/video.mp4');
  }
  const third = resolvePlayback({ ...base, video: video({ episodeNumber: 3 }) });
  assert.equal(third.status, PLAYBACK_STATUS.LOCKED);
  assert.equal(third.isLocked, true);
  assert.equal(third.videoUrl, '', '付费集不得在列表数据中携带原视频地址');
  // 关闭试看后第 1 集也进入付费墙
  const noPreview = resolvePlayback({
    ...base,
    setting: { freeEpisodesForNonVip: 0 },
    video: video({ episodeNumber: 1 }),
  });
  assert.equal(noPreview.status, PLAYBACK_STATUS.LOCKED);
});

test('projectVideo：键集与 API 合同一致，锁定态清空媒体地址', () => {
  const now = new Date('2026-12-09T00:00:00Z');
  const ctx = { user: null, series: null, setting: { freeEpisodesForNonVip: 2 }, unlockedVideoIds: [], now };
  const projected = projectVideo(video({ _id: 'c'.repeat(24), episodeNumber: 9 }), ctx);
  assert.deepEqual(Object.keys(projected).sort(), [
    '_id',
    'coin',
    'duration',
    'episodeNumber',
    'isLocked',
    // 按默认 sort() 码元序，subtitleUrls 在 subtitles 之前
    'subtitleUrls',
    'subtitles',
    'totalLikes',
    'videoImage',
    'videoUrl',
  ]);
  assert.equal(projected.videoUrl, '');
  assert.equal(projected.isLocked, true);
  // L38：未授权时字幕轨道与兼容 Map 同样清空，避免随列表泄露
  assert.deepEqual(projected.subtitles, []);
  assert.deepEqual(projected.subtitleUrls, {});
});

test('媒体凭证：签发-校验往返；错误密钥/过期/篡改一律拒绝', () => {
  const now = Date.parse('2026-12-09T00:00:00Z');
  const cred = issueMediaCredential({
    user: { id: 'u1' },
    video: { _id: 'd'.repeat(24) },
    series: { _id: 'e'.repeat(24) },
    region: 'US',
    now,
    secret: MEDIA_SECRET,
  });
  assert.ok(cred.token.includes('.'));
  assert.equal(new Date(cred.expiresAt).getTime() - now, MEDIA_CREDENTIAL_TTL_MS);
  const payload = verifyMediaCredential(cred.token, { secret: MEDIA_SECRET, now });
  assert.equal(payload.uid, 'u1');
  assert.equal(payload.vid, 'd'.repeat(24));
  assert.equal(payload.sid, 'e'.repeat(24));
  assert.equal(payload.region, 'US');
  assert.equal(verifyMediaCredential(cred.token, { secret: 'wrong-secret', now }), null);
  assert.equal(
    verifyMediaCredential(cred.token, { secret: MEDIA_SECRET, now: now + MEDIA_CREDENTIAL_TTL_MS }),
    null,
    '到期即失效'
  );
  assert.equal(verifyMediaCredential(`${cred.token}x`, { secret: MEDIA_SECRET, now }), null);
});

test('媒体凭证：缺密钥抛错（不允许匿名签发）', () => {
  assert.throws(
    () =>
      issueMediaCredential({
        user: { id: 'u1' },
        video: { _id: 'f'.repeat(24) },
        secret: '',
      }),
    /secret/
  );
});

// ---------- 集成：路由复用授权投影 ----------

test.before(async () => {
  if (!SELF_BOOT) return;
  conn = await connectTestMongoose(MONGO_URI, { serverSelectionTimeoutMS: 5000 });
  child = await startTestApi({
    PORT, MONGO_URI, CLIENT_KEY,
    JWT_SECRET: 'l20-playback-jwt-secret-0123456789',
    ADMIN_KEY: 'l20-playback-admin-key',
  });
});

test.after(async () => {
  await stopTestApiAndDropDb(child, conn);
});

let seriesA;
let seriesB;
let vA1;
let vA3;
let vB1;

test.beforeEach(async () => {
  if (conn?.readyState !== 1) return;
  await Promise.all([
    User.deleteMany({}),
    Setting.deleteMany({}),
    MovieSeries.deleteMany({}),
    ShortVideo.deleteMany({}),
    UnlockHistory.deleteMany({}),
    WatchHistory.deleteMany({}),
  ]);
  await Setting.create({
    freeEpisodesForNonVip: 2,
    adRewardSwitch: true,
    adUnlockSwitch: true,
    maxAdPerDay: 6,
    loginRewardCoins: 0,
  });
  seriesA = await MovieSeries.create({ name: '普通剧', isActive: true });
  seriesB = await MovieSeries.create({ name: '会员剧', isActive: true, vipUnlock: true });
  [vA1, , vA3] = await ShortVideo.create([
    { movieSeries: { _id: seriesA._id, name: seriesA.name }, episodeNumber: 1, coin: 10, isLocked: true, videoUrl: '/a1.mp4' },
    { movieSeries: { _id: seriesA._id, name: seriesA.name }, episodeNumber: 2, coin: 10, isLocked: true, videoUrl: '/a2.mp4' },
    { movieSeries: { _id: seriesA._id, name: seriesA.name }, episodeNumber: 3, coin: 10, isLocked: true, videoUrl: '/a3.mp4' },
  ]);
  vB1 = await ShortVideo.create({
    movieSeries: { _id: seriesB._id, name: seriesB.name },
    episodeNumber: 1,
    coin: 10,
    isLocked: true,
    videoUrl: '/b1.mp4',
  });
});

test('集成：剧集详情按授权投影（试看免费、付费集锁定且无地址、会员剧对非 VIP 全锁）', async (t) => {
  if (!testDatabaseReady(t, conn, SELF_BOOT)) return;
  const reg = await register(uniqueEmail('pb-load'));
  assert.equal(reg.status, 200);
  const userId = reg.body.data.user._id;

  const resA = await fetch(
    `${BASE}/api/client/shortVideo/loadMovieSeriesVideosForUser?movieSeriesId=${seriesA._id}&userId=${userId}`,
    { headers: clientHeaders() }
  );
  assert.equal(resA.status, 200);
  const bodyA = await resA.json();
  assert.equal(bodyA.status, true);
  assert.equal(bodyA.totalVideosCount, 3);
  const [ep1, ep2, ep3] = bodyA.data.videos;
  assert.equal(ep1.isLocked, false);
  assert.equal(ep1.videoUrl, '/a1.mp4');
  assert.equal(ep2.isLocked, false);
  assert.equal(ep3.isLocked, true);
  assert.equal(ep3.videoUrl, '', '付费集地址不得出现在列表');

  const resB = await fetch(
    `${BASE}/api/client/shortVideo/loadMovieSeriesVideosForUser?movieSeriesId=${seriesB._id}&userId=${userId}`,
    { headers: clientHeaders() }
  );
  const bodyB = await resB.json();
  assert.equal(bodyB.data.videos[0].isLocked, true);
  assert.equal(bodyB.data.videos[0].videoUrl, '');
});

test('集成：推荐分组代表集与锁定数使用同一授权口径', async (t) => {
  if (!testDatabaseReady(t, conn, SELF_BOOT)) return;
  const reg = await register(uniqueEmail('pb-group'));
  const userId = reg.body.data.user._id;

  const res = await fetch(
    `${BASE}/api/client/shortVideo/getVideosGroupedByMovieSeries?start=1&limit=10&userId=${userId}`,
    { headers: clientHeaders() }
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  const rowA = body.data.find((s) => String(s._id) === String(seriesA._id));
  assert.ok(rowA, '普通剧应在分组列表中');
  assert.equal(rowA.videos.isLocked, false);
  assert.equal(rowA.videos.videoUrl, '/a1.mp4');
  assert.equal(rowA.totalLockedVideos, 1, '仅第 3 集处于付费墙');
  const rowB = body.data.find((s) => String(s._id) === String(seriesB._id));
  assert.equal(rowB.videos.isLocked, true);
  assert.equal(rowB.videos.videoUrl, '');
});

test('集成：会员专享剧的扣币与广告解锁被硬拒绝，余额与记录不变', async (t) => {
  if (!testDatabaseReady(t, conn, SELF_BOOT)) return;
  const reg = await register(uniqueEmail('pb-vipgate'));
  assert.equal(reg.status, 200);
  const token = reg.body.data.token;
  const userId = reg.body.data.user._id;

  const coinRes = await fetch(`${BASE}/api/client/shortVideo/deductCoinForVideoView`, {
    method: 'POST',
    headers: clientHeaders(token),
    body: JSON.stringify({ shortVideoId: String(vB1._id) }),
  });
  assert.equal(coinRes.status, 403);
  const coinBody = await coinRes.json();
  assert.equal(coinBody.code, 'playback_forbidden');
  assert.equal(coinBody.playbackStatus, PLAYBACK_STATUS.VIP_REQUIRED);

  const adRes = await fetch(`${BASE}/api/client/shortVideo/viewAdToUnlockVideo`, {
    method: 'POST',
    headers: clientHeaders(token),
    body: JSON.stringify({ shortVideoId: String(vB1._id) }),
  });
  assert.equal(adRes.status, 403);

  const fresh = await User.findById(userId).lean();
  assert.equal(fresh.coins, 0);
  assert.equal(await UnlockHistory.countDocuments({ user: userId }), 0);
});

test('集成：普通付费集扣币成功；批量解锁只计付费部分', async (t) => {
  if (!testDatabaseReady(t, conn, SELF_BOOT)) return;
  const regSingle = await register(uniqueEmail('pb-pay-one'));
  const tokenSingle = regSingle.body.data.token;
  const userSingle = regSingle.body.data.user._id;
  await User.updateOne({ _id: userSingle }, { $set: { coins: 100, coin: 100 } });

  const single = await fetch(`${BASE}/api/client/shortVideo/deductCoinForVideoView`, {
    method: 'POST',
    headers: clientHeaders(tokenSingle),
    body: JSON.stringify({ shortVideoId: String(vA3._id) }),
  });
  assert.equal(single.status, 200);
  assert.equal((await single.json()).message, 'Unlocked');
  assert.equal((await User.findById(userSingle).lean()).coins, 90);

  // 另一个用户验证批量：第 1 集试看不计费，仅第 3 集扣款并写一条解锁记录
  const regAuto = await register(uniqueEmail('pb-pay-auto'));
  const tokenAuto = regAuto.body.data.token;
  const userAuto = regAuto.body.data.user._id;
  await User.updateOne({ _id: userAuto }, { $set: { coins: 100, coin: 100 } });

  const auto = await fetch(`${BASE}/api/client/shortVideo/unlockEpisodesAutomatically`, {
    method: 'POST',
    headers: clientHeaders(tokenAuto),
    body: JSON.stringify({ shortVideoIds: [String(vA1._id), String(vA3._id)] }),
  });
  assert.equal(auto.status, 200);
  const autoBody = await auto.json();
  assert.deepEqual(autoBody.data.unlocked.sort(), [String(vA1._id), String(vA3._id)].sort());

  const fresh = await User.findById(userAuto).lean();
  assert.equal(fresh.coins, 90, '第 1 集为试看免费，仅第 3 集计费');
  assert.equal(
    await UnlockHistory.countDocuments({ user: userAuto, unlockType: 'auto' }),
    1,
    '批量解锁只为实际付费集写记录'
  );
});

test('集成：批量解锁遇到缺失集整单拒绝，重复 ID 只计费一次', async (t) => {
  if (!testDatabaseReady(t, conn, SELF_BOOT)) return;
  const reg = await register(uniqueEmail('pb-batch-missing'));
  const { token, user } = reg.body.data;
  const userId = user._id;
  await User.updateOne({ _id: userId }, { $set: { coins: 100, coin: 100 } });
  const paid = String(vA3._id);
  const missing = String(vA1._id);
  await ShortVideo.deleteOne({ _id: missing });
  const unlock = (shortVideoIds) => fetch(`${BASE}/api/client/shortVideo/unlockEpisodesAutomatically`, {
    method: 'POST',
    headers: clientHeaders(token),
    body: JSON.stringify({ shortVideoIds }),
  });
  const charges = () => CoinHistory.countDocuments({ userId, type: CoinHistory.COIN_TYPE.AUTO_UNLOCK });
  for (const ids of [[paid, missing], [missing]]) {
    const response = await unlock(ids);
    assert.equal(response.status, 404);
    assert.equal((await response.json()).status, false);
  }
  assert.equal((await unlock([[paid]])).status, 400);
  assert.equal((await User.findById(userId).lean()).coins, 100);
  assert.equal(await UnlockHistory.countDocuments({ user: userId }), 0);
  assert.equal(await charges(), 0);
  const valid = await unlock([paid, paid.toUpperCase()]);
  assert.equal(valid.status, 200);
  assert.equal((await User.findById(userId).lean()).coins, 90);
  assert.equal(await UnlockHistory.countDocuments({ user: userId }), 1);
  assert.equal(await charges(), 1);
});

async function readHistoryItem(token) {
  const res = await fetch(`${BASE}/api/client/watchHistory/getWatchHistory?limit=20&start=1`, {
    headers: clientHeaders(token),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.data.length, 1);
  return body.data[0];
}

test('集成：观看进度兼容查询串与请求体，只更新当前账号，支持归零', async (t) => {
  if (!testDatabaseReady(t, conn, SELF_BOOT)) return;
  const { user, token } = (await register(uniqueEmail('pb-progress'))).body.data;
  const url = `${BASE}/api/client/watchHistory/handleWatchHistoryCreation`;
  const options = { method: 'POST', headers: clientHeaders(token) };
  const first = await fetch(`${url}?userId=${'f'.repeat(24)}&videoId=${vA1._id}&currentWatchTime=12.5`, options);
  assert.equal(first.status, 200);
  const row = await readHistoryItem(token);
  assert.equal(row.user, user._id);
  assert.equal(row.currentWatchTime, 12.5);
  assert.equal(row.movieSeries._id, String(seriesA._id));
  const reset = await fetch(url, {
    ...options, body: JSON.stringify({ shortVideoId: vA1._id, currentWatchTime: 0 }),
  });
  assert.equal(reset.status, 200);
  const updated = await readHistoryItem(token);
  assert.equal(updated._id, row._id);
  assert.equal(updated.currentWatchTime, 0);
});

test('集成：观看进度拒绝无效视频和非法秒数，不新增孤立记录或覆盖有效进度', async (t) => {
  if (!testDatabaseReady(t, conn, SELF_BOOT)) return;
  const { user, token } = (await register(uniqueEmail('pb-progress-invalid'))).body.data;
  await WatchHistory.create({ user: user._id, shortVideo: vA1._id, movieSeries: seriesA._id, currentWatchTime: 17 });
  const cases = [
    [{}, 400],
    [{ videoId: 'bad-id' }, 400],
    [{ videoId: 'f'.repeat(24) }, 404],
    ...[-1, 'NaN', 'Infinity', true, [2]].map((currentWatchTime) => [{ videoId: vA1._id, currentWatchTime }, 400]),
  ];
  const statuses = [];
  for (const [payload] of cases) {
    const res = await fetch(`${BASE}/api/client/watchHistory/handleWatchHistoryCreation`, {
      method: 'POST', headers: clientHeaders(token), body: JSON.stringify(payload),
    });
    statuses.push(res.status);
  }
  assert.deepEqual(statuses, cases.map(([, status]) => status));
  assert.equal((await readHistoryItem(token)).currentWatchTime, 17);
});

test('集成：历史条目按当前会员有效期返回媒体地址，到期后清空', async (t) => {
  if (!testDatabaseReady(t, conn, SELF_BOOT)) return;
  const reg = await register(uniqueEmail('pb-history'));
  const userId = reg.body.data.user._id;
  await WatchHistory.create({
    user: userId,
    shortVideo: vB1._id,
    movieSeries: seriesB._id,
    watchedAt: new Date(),
  });

  await User.updateOne({ _id: userId }, {
    $set: { plan: 'vip', planExpiry: new Date(Date.now() + 3600000) },
  });
  const active = await readHistoryItem(reg.body.data.token);
  assert.equal(active.shortVideo.videoUrl, '/b1.mp4');
  assert.equal(active.shortVideo.isLocked, false);
  await User.updateOne({ _id: userId }, { $set: { planExpiry: new Date(Date.now() - 60000) } });
  const expired = await readHistoryItem(reg.body.data.token);
  assert.equal(expired.shortVideo.videoUrl, '', '非 VIP 不得继续拿到会员剧地址');
  assert.equal(expired.shortVideo.isLocked, true);
});

test('集成：历史条目改属会员剧后采用当前剧集信息及权限，剧集失效后不再返回地址', async (t) => {
  if (!testDatabaseReady(t, conn, SELF_BOOT)) return;
  const { user, token } = (await register(uniqueEmail('pb-history-move'))).body.data;
  await WatchHistory.create({ user: user._id, shortVideo: vA1._id, movieSeries: seriesA._id });
  assert.equal((await readHistoryItem(token)).shortVideo.videoUrl, '/a1.mp4');
  await ShortVideo.updateOne({ _id: vA1._id }, { $set: { 'movieSeries._id': seriesB._id } });
  const moved = await readHistoryItem(token);
  assert.equal(moved.shortVideo.videoUrl, '');
  assert.equal(moved.shortVideo.isLocked, true);
  assert.equal(moved.movieSeries._id, String(seriesB._id));
  assert.equal(moved.movieSeries.name, seriesB.name);
  assert.equal(moved.movieSeries.vipUnlock, undefined);
  assert.equal(moved.shortVideo.movieSeries, undefined);
  await MovieSeries.deleteOne({ _id: seriesB._id });
  const removed = await readHistoryItem(token);
  assert.equal(removed.movieSeries, null);
  assert.equal(removed.shortVideo.videoUrl, '');
  assert.equal(removed.shortVideo.isLocked, true);
});
