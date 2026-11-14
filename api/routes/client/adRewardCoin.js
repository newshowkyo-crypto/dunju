const express = require('express');
const AdReward = require('../../models/AdReward');
const User = require('../../models/User');
const { clientOptionalAuth } = require('../../middlewares/auth');

const router = express.Router();

// 对齐原版 adRewardCoin/getAdRewardByUser?userId=
// 返回：{ status, message, data: [...], userWatchAds: { count } }
router.get('/getAdRewardByUser', clientOptionalAuth, async (req, res) => {
  try {
    const userId = req.query.userId || req.user?.id;
    if (!userId) return res.json({ status: false, message: 'Oops! Invalid details!' });

    const user = await User.findById(userId).lean();
    if (!user) return res.json({ status: false, message: 'Oops! Invalid details!' });

    const data = await AdReward.find().sort({ adDisplayInterval: 1 }).lean();
    const today = new Date().toISOString().split('T')[0];
    const count = user.adWatchDate === today ? user.adWatchCount || 0 : 0;
    res.json({
      status: true,
      message: 'Retrive AdRewardCoin Successfully',
      data,
      userWatchAds: { count },
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
