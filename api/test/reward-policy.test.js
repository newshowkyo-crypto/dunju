'use strict';

// L75：测试库守卫（先于库名常量初始化）。
const { resolveTestMongoUri, connectTestMongoose, testDatabaseReady } = require('./helpers/test-db');

/**
 * L18 签到/注册/邀请奖励服务端决定（回归）。
 *
 * 验收：合法奖励正确发放；重复、过期和多时区边界结果一致；外部请求无权决定金额。
 * 覆盖：
 *  - 每日边界时区工具（UTC vs Asia/Shanghai、非法时区回退、DST/月末安全的 addDays）
 *  - 注册欢迎金开关开/关 + 金额仅由服务端配置决定（请求参数不得影响）
 *  - 邀请奖励：自荐拒绝、重复申请拒绝、开关关闭拒绝、并发双申请恰一方生效且各得一次
 *  - 签到：同日重复被拒、昨日连续 streak、请求携带的金额参数被忽略、按配置时区判定今日
 *  - 广告奖励：maxAdPerDay 上限、跨日计数重置、earned 恒为 AdReward 配置值
 */

const test = require('node:test');
const assert = require('node:assert');
const { startTestApi, stopTestApiAndDropDb } = require('./helpers/selfboot-api');

const SELF_BOOT = process.env.REWARD_POLICY_SELF_BOOT === '1';
const PORT = Number(process.env.REWARD_POLICY_PORT || 18119);
const BASE = `http://127.0.0.1:${PORT}`;
const CLIENT_KEY = process.env.REWARD_POLICY_CLIENT_KEY || 'l18-reward-policy-client-key';
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l18_reward', 'REWARD_POLICY_MONGO_URI');
const { dayKey, addDays, resolveTimezone } = require('../lib/reward-calendar');

const User = require('../models/User');
const Setting = require('../models/Setting');
const DailyReward = require('../models/DailyReward');
const AdReward = require('../models/AdReward');
const CoinHistory = require('../models/CoinHistory');

let child;
let conn;

function clientHeaders(token) {
  return token
    ? { key: CLIENT_KEY, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
    : { key: CLIENT_KEY, 'Content-Type': 'application/json' };
}

async function register(email, action = 'loginOrSignUp') {
  const res = await fetch(`${BASE}/api/client/user/${action}`, {
    method: 'POST',
    headers: clientHeaders(),
    body: JSON.stringify({
      name: 'Reward Policy User',
      email,
      password: 'test-password-123',
    }),
  });
  return { status: res.status, body: await res.json() };
}

function uniqueEmail(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.test`;
}

test.before(async () => {
  if (!SELF_BOOT) return;
  conn = await connectTestMongoose(MONGO_URI, { serverSelectionTimeoutMS: 5000 });
  child = await startTestApi({
    PORT, MONGO_URI, CLIENT_KEY,
    JWT_SECRET: 'l18-reward-policy-jwt-secret-0123456789',
    ADMIN_KEY: 'l18-reward-policy-admin-key',
  });
});

test.after(async () => {
  await stopTestApiAndDropDb(child, conn);
});

test.beforeEach(async () => {
  if (conn?.readyState !== 1) return;
  await Promise.all([
    User.deleteMany({}),
    Setting.deleteMany({}),
    DailyReward.deleteMany({}),
    AdReward.deleteMany({}),
    CoinHistory.deleteMany({}),
  ]);
  await Setting.create({});
  await DailyReward.insertMany(
    Array.from({ length: 7 }, (_, i) => ({ day: i + 1, dailyRewardCoin: (i + 1) * 10 }))
  );
  await AdReward.create({ adLabel: 'reward-1', adDisplayInterval: 30, coinEarnedFromAd: 5 });
});

test('时区工具：UTC 与 Asia/Shanghai 同一时刻日期不同，非法时区回退 UTC', () => {
  const instant = new Date('2026-12-09T16:30:00Z');
  assert.equal(dayKey(instant, 'UTC'), '2026-12-09');
  assert.equal(dayKey(instant, 'Asia/Shanghai'), '2026-12-10');
  assert.equal(dayKey(instant, 'Not/AZone'), '2026-12-09');
  assert.equal(resolveTimezone('Not/AZone'), 'UTC');
  assert.equal(resolveTimezone(undefined), 'UTC');
  assert.equal(dayKey(instant, undefined), '2026-12-09');
});

test('时区工具：addDays 跨 DST 与月末稳定推进一天', () => {
  // 2026-03-08 是 America/New_York 的 DST 开始日（本地跳变），日期推进必须稳定。
  const before = new Date(Date.UTC(2026, 2, 7, 12, 0, 0)); // NY 本地 2026-03-07
  assert.equal(dayKey(before, 'America/New_York'), '2026-03-07');
  assert.equal(addDays(before, 'America/New_York', 1), '2026-03-08');
  assert.equal(addDays(new Date(Date.UTC(2026, 2, 8, 12)), 'America/New_York', -1), '2026-03-07');
  // 月末推进
  assert.equal(addDays(new Date(Date.UTC(2026, 0, 31, 12)), 'UTC', 1), '2026-02-01');
  assert.equal(addDays(new Date(Date.UTC(2026, 11, 31, 12)), 'Asia/Shanghai', 1), '2027-01-01');
});

test('空站注册：两个注册入口均不发欢迎金，也不创建站点设置', async (t) => {
  if (!testDatabaseReady(t, conn, SELF_BOOT)) return;
  await Setting.deleteMany({});
  for (const action of ['loginOrSignUp', 'authenticateOrRegister']) {
    const result = await register(uniqueEmail('empty'), action);
    assert.equal(result.status, 200);
    assert.equal(result.body.data.user.coins, 0);
    const user = await User.findById(result.body.data.user._id).lean();
    assert.equal(user.coins, 0);
    assert.equal(user.loginRewardClaimed, false);
  }
  assert.equal(await CoinHistory.countDocuments(), 0);
  assert.equal(await Setting.countDocuments(), 0);
});

test('空站邀请：不绑定邀请关系，不给双方入账', async (t) => {
  if (!testDatabaseReady(t, conn, SELF_BOOT)) return;
  await Setting.deleteMany({});
  const inviter = await register(uniqueEmail('empty-inviter'));
  const invitee = await register(uniqueEmail('empty-invitee'));
  const response = await fetch(`${BASE}/api/client/user/validateAndApplyReferralCode`, {
    method: 'PATCH',
    headers: clientHeaders(invitee.body.data.token),
    body: JSON.stringify({ referralCode: inviter.body.data.user.referralCode }),
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, 'REFERRAL_DISABLED');
  assert.equal(await User.countDocuments({ referredBy: { $ne: null } }), 0);
  assert.equal(await User.countDocuments({ coins: 0 }), 2);
  assert.equal(await CoinHistory.countDocuments(), 0);
});

test('注册欢迎金：开启按配置发放；关闭时无余额无流水；金额不受请求影响', async (t) => {
  if (!testDatabaseReady(t, conn, SELF_BOOT)) return;

  await Setting.updateOne({}, { $set: { loginRewardCoins: 5000, loginRewardSwitch: true } });
  const openRes = await register(uniqueEmail('reg-on'));
  assert.equal(openRes.status, 200);
  assert.equal(openRes.body.data.user.coins, 5000);
  const openUser = await User.findById(openRes.body.data.user._id).lean();
  assert.equal(openUser.loginRewardClaimed, true);

  await Setting.updateOne({}, { $set: { loginRewardSwitch: false } });
  const closedRes = await register(uniqueEmail('reg-off'));
  assert.equal(closedRes.status, 200);
  assert.equal(closedRes.body.data.user.coins, 0);
  const closedUser = await User.findById(closedRes.body.data.user._id).lean();
  assert.equal(closedUser.loginRewardClaimed, false);

  const histories = await CoinHistory.find({ type: CoinHistory.COIN_TYPE.LOGIN_REWARD }).lean();
  assert.equal(histories.length, 1);
  assert.equal(histories[0].coin, 5000);
  assert.equal(histories[0].bizKey.startsWith('register-reward:'), true);
});

test('邀请奖励：金额取配置、自荐/重复/关闭被拒、并发双申请恰一方生效', async (t) => {
  if (!testDatabaseReady(t, conn, SELF_BOOT)) return;
  await Setting.updateOne(
    {},
    {
      $set: {
        loginRewardCoins: 100,
        referralRewardCoins: 40,
        loginRewardSwitch: true,
        referralRewardSwitch: true,
      },
    }
  );

  const inviterRes = await register(uniqueEmail('inviter'));
  const inviteeRes = await register(uniqueEmail('invitee'));
  assert.equal(inviterRes.status, 200);
  assert.equal(inviteeRes.status, 200);
  const inviterCode = inviterRes.body.data.user.referralCode;
  const inviteeToken = inviteeRes.body.data.token;
  const inviteeId = inviteeRes.body.data.user._id;
  assert.ok(inviterCode);

  const apply = (code, token) =>
    fetch(`${BASE}/api/client/user/validateAndApplyReferralCode?referralCode=${encodeURIComponent(code)}`, {
      method: 'PATCH',
      headers: clientHeaders(token),
    }).then(async (r) => ({ status: r.status, body: await r.json() }));

  // 正常：金额来自 Setting（40）；同请求附带伪造金额不影响结果
  const ok = await fetch(
    `${BASE}/api/client/user/validateAndApplyReferralCode?referralCode=${encodeURIComponent(
      inviterCode
    )}&amount=99999&coin=99999`,
    { method: 'PATCH', headers: clientHeaders(inviteeToken) }
  );
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).data.reward, 40);

  let inviteeAfter = await User.findById(inviteeId).lean();
  assert.equal(inviteeAfter.coins, 100 + 40); // 注册 100 + 邀请 40
  assert.ok(inviteeAfter.referredBy);
  const referrerAfter = await User.findOne({ referralCode: inviterCode }).lean();
  assert.equal(referrerAfter.coins, 100 + 40);

  // 重复申请：同一用户再提交被拒，余额不变
  const repeat = await apply(inviterCode, inviteeToken);
  assert.equal(repeat.status, 400);
  assert.equal(repeat.body.message, 'Referral code already applied');
  assert.equal((await User.findById(inviteeId).lean()).coins, 140);

  // 自荐：邀请人使用自己的推荐码被拒
  const self = await apply(inviterCode, inviterRes.body.data.token);
  assert.equal(self.status, 400);
  assert.equal(self.body.message, 'Cannot use own referral code');

  // 关闭开关后被拒
  await Setting.updateOne({}, { $set: { referralRewardSwitch: false } });
  const offUser = await register(uniqueEmail('off-invitee'));
  const off = await apply(inviterCode, offUser.body.data.token);
  assert.equal(off.status, 400);
  assert.equal(off.body.message, 'Referral is disabled');
  await Setting.updateOne({}, { $set: { referralRewardSwitch: true } });

  // 并发双申请：条件占位保证恰一方成功，双方各得一次
  const concInvitee = await register(uniqueEmail('conc-c'));
  const concInviter = await register(uniqueEmail('conc-inviter'));
  const concCode = concInviter.body.data.user.referralCode;
  const results = await Promise.all([apply(concCode, concInvitee.body.data.token), apply(concCode, concInvitee.body.data.token)]);
  assert.equal(results.filter((r) => r.status === 200).length, 1);
  const concAfter = await User.findById(concInvitee.body.data.user._id).lean();
  assert.equal(concAfter.coins, 100 + 40);

  const referralRows = await CoinHistory.find({ type: CoinHistory.COIN_TYPE.REFERRAL }).lean();
  assert.equal(referralRows.length, 4); // 两次成功 × (被邀请人 + 邀请人)
});

test('签到：按配置时区判定今日、同日重复被拒、请求金额被忽略', async (t) => {
  if (!testDatabaseReady(t, conn, SELF_BOOT)) return;
  await Setting.updateOne({}, { $set: { dailyRewardTimezone: 'Asia/Shanghai', loginRewardCoins: 100 } });

  const reg = await register(uniqueEmail('checkin'));
  assert.equal(reg.status, 200);
  const userId = reg.body.data.user._id;
  const token = reg.body.data.token;
  const tz = 'Asia/Shanghai';
  const today = dayKey(new Date(), tz);
  const yesterdayStr = addDays(new Date(), tz, -1);

  await User.updateOne(
    { _id: userId },
    { $set: { 'dailyCheckIn.lastDate': yesterdayStr, 'dailyCheckIn.streak': 5 } }
  );

  // 携带伪造金额参数：服务端忽略，仍按 streak 6 → DailyReward day6=60 发放
  const first = await fetch(`${BASE}/api/client/dailyCoinReward/handleDailyCheckInReward?dailyRewardCoin=99999`, {
    method: 'POST',
    headers: clientHeaders(token),
  });
  assert.equal(first.status, 200);
  const firstBody = await first.json();
  assert.equal(firstBody.data.reward, 60);
  assert.equal(firstBody.data.streak, 6);
  assert.equal(firstBody.data.day, 6);
  assert.equal(firstBody.data.coins, 100 + 60);

  const second = await fetch(`${BASE}/api/client/dailyCoinReward/handleDailyCheckInReward`, {
    method: 'POST',
    headers: clientHeaders(token),
  });
  assert.equal(second.status, 400);
  assert.equal((await second.json()).message, 'Already checked in today');

  const user = await User.findById(userId).lean();
  assert.equal(user.coins, 160);
  assert.equal(user.coin, 160);
  assert.equal(user.rewardCoin, 60);
  assert.equal(user.dailyCheckIn.streak, 6);
  assert.equal(user.dailyCheckIn.lastDate, today);
  const rows = await CoinHistory.find({ bizKey: `check-in:${userId}:${today}` }).lean();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].type, CoinHistory.COIN_TYPE.DAILY_CHECK_IN);
});

test('广告奖励：次数上限、跨日重置、earned 恒为配置值', async (t) => {
  if (!testDatabaseReady(t, conn, SELF_BOOT)) return;
  await Setting.updateOne({}, {
    $set: {
      maxAdPerDay: 2,
      dailyRewardTimezone: 'UTC',
      loginRewardCoins: 100,
      // L19：广告奖励默认关闭，本用例显式开启以验证开关打开时的合法路径
      adRewardSwitch: true,
    },
  });
  const today = dayKey(new Date(), 'UTC');

  const reg = await register(uniqueEmail('ad'));
  assert.equal(reg.status, 200);
  const userId = reg.body.data.user._id;
  const token = reg.body.data.token;

  for (let i = 0; i < 2; i += 1) {
    const r = await fetch(
      `${BASE}/api/client/user/handleAdWatchReward?userId=${userId}&adLabel=reward-1&coinEarnedFromAd=99999`,
      { method: 'PATCH', headers: clientHeaders(token) }
    );
    assert.equal(r.status, 200);
    assert.equal((await r.json()).data.earned, 5);
  }
  const third = await fetch(
    `${BASE}/api/client/user/handleAdWatchReward?userId=${userId}&adLabel=reward-1`,
    { method: 'PATCH', headers: clientHeaders(token) }
  );
  assert.equal(third.status, 400);
  assert.equal((await third.json()).message, 'Daily ad limit reached');

  let user = await User.findById(userId).lean();
  assert.equal(user.adWatchCount, 2);
  assert.equal(user.adWatchDate, today);
  assert.equal(user.coins, 100 + 10);
  assert.equal(user.rewardCoin, 10);

  // 跨日：昨日已看满，今天重新从 1 计
  const other = await register(uniqueEmail('ad-tomorrow'));
  const yesterdayStr = addDays(new Date(), 'UTC', -1);
  await User.updateOne(
    { _id: other.body.data.user._id },
    { $set: { adWatchCount: 2, adWatchDate: yesterdayStr } }
  );
  const cross = await fetch(
    `${BASE}/api/client/user/handleAdWatchReward?userId=${other.body.data.user._id}&adLabel=reward-1`,
    { method: 'PATCH', headers: clientHeaders(other.body.data.token) }
  );
  assert.equal(cross.status, 200);
  assert.equal((await cross.json()).data.adWatchCount, 1);
  user = await User.findById(other.body.data.user._id).lean();
  assert.equal(user.adWatchCount, 1);
  assert.equal(user.adWatchDate, today);
});


test('签到展示与入账共用时区、连续第八日、断签重置及同日并发幂等', async (t) => {
  if (!testDatabaseReady(t, conn, SELF_BOOT)) return;
  const tz = 'Asia/Shanghai';
  await Setting.updateOne({}, { $set: { dailyRewardTimezone: tz } });
  const reg = await register(uniqueEmail('cycle'));
  const userId = reg.body.data.user._id;
  const headers = clientHeaders(reg.body.data.token);
  const root = BASE + '/api/client/dailyCoinReward/';
  const schedule = async () => (await fetch(root + 'getDailyRewardCoinByUser', { headers })).json();
  const check = () => fetch(root + 'handleDailyCheckInReward', { method: 'PATCH', headers });
  await User.updateOne({ _id: userId }, { $set: {
    'dailyCheckIn.lastDate': addDays(new Date(), tz, -1), 'dailyCheckIn.streak': 7,
  } });
  const next = await schedule();
  assert.equal(next.streak, 7);
  assert.equal(next.day, 1);
  assert.equal(next.claimed, false);
  assert.equal(next.data.filter((row) => row.isCheckIn).length, 0);
  assert.equal(next.timezone, tz);
  const responses = await Promise.all([check(), check()]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 400]);
  const after = await schedule();
  assert.equal(after.streak, 8);
  assert.equal(after.day, 1);
  assert.equal(after.claimed, true);
  assert.deepEqual(after.data.filter((row) => row.isCheckIn).map((row) => row.day), [1]);
  assert.equal(await CoinHistory.countDocuments({ bizKey: 'check-in:' + userId + ':' + next.today }), 1);
  await User.updateOne({ _id: userId }, { $set: { 'dailyCheckIn.lastDate': addDays(new Date(), tz, -2) } });
  assert.equal((await schedule()).streak, 0);
  await DailyReward.deleteOne({ day: 1 });
  assert.equal((await check()).status, 400);
});

test('后台奖励规则拒绝无效天数、空标签、负值和非整数', async () => {
  for (const day of [0, 1.5, 8]) {
    await assert.rejects(new DailyReward({ day, dailyRewardCoin: 10 }).validate(), { name: 'ValidationError' });
  }
  await new DailyReward({ day: 7, dailyRewardCoin: 0 }).validate();
  const ad = { adLabel: 'reward', adDisplayInterval: 0, coinEarnedFromAd: 1 };
  await new AdReward(ad).validate();
  for (const change of [{ adLabel: ' ' }, { adDisplayInterval: -1 }, { coinEarnedFromAd: 0 }, { coinEarnedFromAd: 1.2 }]) {
    await assert.rejects(new AdReward({ ...ad, ...change }).validate(), { name: 'ValidationError' });
  }
  await assert.rejects(new DailyReward({ day: 1, dailyRewardCoin: 1.2 }).validate(), { name: 'ValidationError' });
});
