const express = require('express');
const DailyReward = require('../../models/DailyReward');
const Setting = require('../../models/Setting');
const User = require('../../models/User');
const { creditDailyCheckIn } = require('../../services/ledger');
const { dayKey, addDays } = require('../../lib/reward-calendar');
const { clientUserAuth } = require('../../middlewares/auth');

const router = express.Router();

// L15：账户奖励数据与发奖操作均属私有——必须登录且只能针对会话主体；
// 奖励金额由服务端按签到规则计算，忽略请求传入的 dailyRewardCoin。

// 对齐原版 dailyCoinReward/getDailyRewardCoinByUser?userId=
// 返回：{ status, message, data: [{ day, reward, isCheckIn }], streak }
router.get('/getDailyRewardCoinByUser', clientUserAuth, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).lean();
    if (!user) return res.status(404).json({ status: false, message: 'User not found.' });

    const plans = await DailyReward.find().sort({ day: 1 }).lean();
    const streak = user.dailyCheckIn?.streak || 0;
    const data = plans.map((p) => ({
      day: p.day,
      reward: p.dailyRewardCoin,
      isCheckIn: p.day <= streak,
    }));
    res.json({
      status: true,
      message: 'Retrive DailyRewardCoin Successfully',
      data,
      streak,
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 dailyCoinReward/handleDailyCheckInReward?userId=&dailyRewardCoin=
const handleDailyCheckIn = async (req, res) => {
  try {
    const userId = req.user.id;
    // L18：每日边界按店铺配置时区计算，签到与广告重置使用同一口径
    const setting = await Setting.findOne().lean();
    const timezone = setting?.dailyRewardTimezone || 'UTC';
    const now = new Date();
    const today = dayKey(now, timezone);
    const yesterdayStr = addDays(now, timezone, -1);
    const user = await User.findById(userId);

    if (user.dailyCheckIn.lastDate === today) {
      return res.status(400).json({ status: false, message: 'Already checked in today' });
    }

    const streak = user.dailyCheckIn.lastDate === yesterdayStr ? user.dailyCheckIn.streak + 1 : 1;

    const rewards = await DailyReward.find().sort({ day: 1 }).lean();
    const dayIndex = (streak - 1) % 7;
    const reward = Number(rewards[dayIndex]?.dailyRewardCoin);
    if (!Number.isFinite(reward) || reward < 0) {
      return res.status(400).json({ status: false, message: 'Reward rule not configured' });
    }

    // L17：余额、rewardCoin、签到状态与流水经统一账本同事务写入（同日幂等）
    await creditDailyCheckIn({ userId, reward, today, streak });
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
