const express = require('express');
const DailyReward = require('../../models/DailyReward');
const Setting = require('../../models/Setting');
const User = require('../../models/User');
const { creditDailyCheckIn } = require('../../services/ledger');
const { dayKey, addDays, resolveTimezone } = require('../../lib/reward-calendar');
const { clientUserAuth } = require('../../middlewares/auth');

const router = express.Router();

function rewardWindow(user, setting, now = new Date()) {
  const timezone = resolveTimezone(setting?.dailyRewardTimezone);
  const today = dayKey(now, timezone);
  const last = user.dailyCheckIn?.lastDate;
  const claimed = last === today;
  const streak = claimed || last === addDays(now, timezone, -1)
    ? Number(user.dailyCheckIn?.streak) || 0 : 0;
  const day = ((claimed ? Math.max(0, streak - 1) : streak) % 7) + 1;
  return { day, today, timezone, claimed, streak };
}

// L15：账户奖励数据与发奖操作均属私有——必须登录且只能针对会话主体；
// 奖励金额由服务端按签到规则计算，忽略请求传入的 dailyRewardCoin。

// 对齐原版 dailyCoinReward/getDailyRewardCoinByUser?userId=
// 返回：{ status, message, data: [{ day, reward, isCheckIn }], streak }
router.get('/getDailyRewardCoinByUser', clientUserAuth, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).lean();
    if (!user) return res.status(404).json({ status: false, message: 'User not found.' });

    const [plans, setting] = await Promise.all([
      DailyReward.find({ day: { $gte: 1, $lte: 7 } }).sort({ day: 1 }).lean(),
      Setting.findOne().select('dailyRewardTimezone').lean(),
    ]);
    const window = rewardWindow(user, setting);
    const data = plans.map((p) => ({
      day: p.day,
      reward: p.dailyRewardCoin,
      isCheckIn: p.day < window.day || (p.day === window.day && window.claimed),
    }));
    res.set('Cache-Control', 'private, no-store');
    res.json({ status: true, message: 'Daily reward schedule', data, ...window });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 dailyCoinReward/handleDailyCheckInReward?userId=&dailyRewardCoin=
const handleDailyCheckIn = async (req, res) => {
  try {
    const userId = req.user.id;
    // L18：每日边界按店铺配置时区计算，签到与广告重置使用同一口径
    const [setting, user] = await Promise.all([
      Setting.findOne().select('dailyRewardTimezone').lean(),
      User.findById(userId).lean(),
    ]);
    if (!user) return res.status(404).json({ status: false, message: 'User not found.' });
    const window = rewardWindow(user, setting);
    const { today, day } = window;
    if (window.claimed) {
      return res.status(400).json({ status: false, message: 'Already checked in today' });
    }
    const streak = window.streak + 1;
    const rule = await DailyReward.findOne({ day }).lean();
    const reward = rule?.dailyRewardCoin;
    if (!Number.isSafeInteger(reward) || reward < 0) {
      return res.status(400).json({ status: false, message: 'Reward rule not configured' });
    }

    // L17：余额、rewardCoin、签到状态与流水经统一账本同事务写入（同日幂等）
    const result = await creditDailyCheckIn({ userId, reward, today, streak });
    if (result.duplicate) {
      return res.status(400).json({ status: false, message: 'Already checked in today' });
    }
    const fresh = await User.findById(userId).lean();

    res.json({
      status: true,
      message: 'Check-in reward granted',
      data: {
        coins: fresh?.coin ?? 0,
        streak: fresh?.dailyCheckIn?.streak ?? streak,
        reward,
        day: fresh?.dailyCheckIn?.streak ?? streak,
      },
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
};

router.post('/handleDailyCheckInReward', clientUserAuth, handleDailyCheckIn);
router.patch('/handleDailyCheckInReward', clientUserAuth, handleDailyCheckIn);

module.exports = router;
