const express = require('express');
const DailyReward = require('../../models/DailyReward');
const User = require('../../models/User');
const CoinHistory = require('../../models/CoinHistory');
const { recordCoin } = require('../../utils/coin');
const { clientOptionalAuth, clientUserAuth } = require('../../middlewares/auth');

const router = express.Router();

const resolveUser = (req) => {
  const userId = req.query.userId || req.user?.id;
  return userId || null;
};

// 对齐原版 dailyCoinReward/getDailyRewardCoinByUser?userId=
// 返回：{ status, message, data: [{ day, reward, isCheckIn }], streak }
router.get('/getDailyRewardCoinByUser', clientOptionalAuth, async (req, res) => {
  try {
    const userId = resolveUser(req);
    if (!userId) return res.json({ status: false, message: 'Oops ! Invalid details!' });

    const user = await User.findById(userId).lean();
    if (!user) return res.json({ status: false, message: 'Oops ! Invalid details!' });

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
    const userId = resolveUser(req);
    if (!userId) return res.json({ status: false, message: 'Oops ! Invalid details!' });

    const today = new Date().toISOString().split('T')[0];
    const user = await User.findById(userId);

    if (user.dailyCheckIn.lastDate === today) {
      return res.status(400).json({ status: false, message: 'Already checked in today' });
    }

    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayStr = yesterday.toISOString().split('T')[0];
    const streak = user.dailyCheckIn.lastDate === yesterdayStr ? user.dailyCheckIn.streak + 1 : 1;

    const rewards = await DailyReward.find().sort({ day: 1 }).lean();
    const dayIndex = (streak - 1) % 7;
    const reward = Number(
      req.query.dailyRewardCoin || req.body?.dailyRewardCoin || rewards[dayIndex]?.dailyRewardCoin || 10
    );

    user.coins += reward;
    user.rewardCoin = (user.rewardCoin || 0) + reward;
    user.dailyCheckIn = { lastDate: today, streak };
    await user.save();

    await recordCoin({
      userId: user._id,
      coin: reward,
      type: CoinHistory.COIN_TYPE.DAILY_CHECK_IN,
    });

    res.json({
      status: true,
      message: 'Check-in reward granted',
      data: { coins: user.coins, streak, reward, day: streak },
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
};

router.post('/handleDailyCheckInReward', clientUserAuth, handleDailyCheckIn);
router.patch('/handleDailyCheckInReward', clientUserAuth, handleDailyCheckIn);

module.exports = router;
