const express = require('express');
const jwt = require('jsonwebtoken');
const User = require('../../models/User');
const Setting = require('../../models/Setting');
const CoinHistory = require('../../models/CoinHistory');
const { recordCoin } = require('../../utils/coin');
const { clientAuth, clientOptionalAuth, clientUserAuth } = require('../../middlewares/auth');

const router = express.Router();

const signToken = (user) =>
  jwt.sign({ id: user._id, role: 'user' }, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRE || '24h',
  });

const publicUser = (u) => ({
  _id: u._id,
  name: u.name,
  email: u.email,
  image: u.image || u.profileImage || '',
  coins: u.coins,
  coin: u.coin ?? u.coins,
  rewardCoin: u.rewardCoin || 0,
  purchasedCoin: u.purchasedCoin || 0,
  plan: u.plan || '',
  planExpiry: u.planExpiry || null,
  isVip: !!u.isVip,
  vipPlanEndDate: u.vipPlanEndDate || null,
  referralCode: u.referralCode || '',
  uniqueId: u.uniqueId || '',
  isAnonymouse: !!u.isAnonymouse,
});

// 对齐原版 user/loginOrSignUp
// 返回：{ status, message, data: { token, user } }
router.post('/loginOrSignUp', clientAuth, async (req, res) => {
  try {
    const { name, email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ status: false, message: 'Please provide email and password' });
    }

    let user = await User.findOne({ email });
    const isNew = !user;

    if (isNew) {
      if (!name) return res.status(400).json({ status: false, message: 'Name is required' });
      const setting = await Setting.findOne();
      const loginReward = setting?.loginRewardCoins ?? 5000;
      const referralCode = 'REF' + Math.random().toString(36).slice(2, 10).toUpperCase();
      user = await User.create({
        name,
        email,
        password,
        coins: loginReward,
        referralCode,
        loginRewardClaimed: true,
      });
      await recordCoin({
        userId: user._id,
        coin: loginReward,
        type: CoinHistory.COIN_TYPE.LOGIN_REWARD,
        uniqueId: user.uniqueId || '',
      });
    } else {
      const isMatch = await user.comparePassword(password);
      if (!isMatch) return res.status(400).json({ status: false, message: 'Oops ! Invalid details!' });
      if (user.isBlocked) return res.status(403).json({ status: false, message: 'Account blocked' });
    }

    res.json({
      status: true,
      message: isNew ? 'Registered successfully' : 'Login successful',
      data: { token: signToken(user), user: publicUser(user) },
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 user/authenticateOrRegister（游客一键登录）
// 注：原版先经 Firebase Auth 取得 token 再调用本接口；复刻版无 Firebase，
// 因此直接以 key 校验放行，账号由本地 User 集合维护。
router.post('/authenticateOrRegister', clientAuth, async (req, res) => {
  try {
    const { name, email, password } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ status: false, message: 'Please provide email and password' });
    }
    let user = await User.findOne({ email });
    if (!user) {
      const setting = await Setting.findOne();
      const loginReward = setting?.loginRewardCoins ?? 5000;
      const referralCode = 'REF' + Math.random().toString(36).slice(2, 10).toUpperCase();
      user = await User.create({
        name: name || 'User',
        email,
        password,
        coins: loginReward,
        referralCode,
        loginRewardClaimed: true,
      });
      await recordCoin({
        userId: user._id,
        coin: loginReward,
        type: CoinHistory.COIN_TYPE.LOGIN_REWARD,
        uniqueId: user.uniqueId || '',
      });
    } else {
      const isMatch = await user.comparePassword(password);
      if (!isMatch) return res.status(400).json({ status: false, message: 'Oops ! Invalid details!' });
    }
    res.json({
      status: true,
      message: 'Success',
      data: { token: signToken(user), user: publicUser(user) },
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 user/fetchProfile?userId=
// 返回：{ status, message, data: user }
router.get('/fetchProfile', clientOptionalAuth, async (req, res) => {
  try {
    const userId = req.query.userId || req.user?.id;
    if (!userId) {
      return res.json({ status: false, message: 'Oops ! Invalid details!' });
    }
    const user = await User.findById(userId).select('-password').lean();
    if (!user) return res.json({ status: false, message: 'User does not found.' });
    res.json({ status: true, message: 'Success', data: publicUser(user) });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 user/deleteUserAccount?userId=
router.delete('/deleteUserAccount', clientUserAuth, async (req, res) => {
  try {
    await User.findByIdAndDelete(req.user.id);
    res.json({ status: true, message: 'Account deleted' });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 user/validateAndApplyReferralCode?userId=&referralCode=
router.patch('/validateAndApplyReferralCode', clientUserAuth, async (req, res) => {
  try {
    const referralCode = req.query.referralCode || req.body?.referralCode;
    const setting = await Setting.findOne();
    const reward = setting?.referralRewardCoins ?? 40;

    const referrer = await User.findOne({ referralCode });
    if (!referrer) return res.status(400).json({ status: false, message: 'Invalid referral code' });
    if (String(referrer._id) === String(req.user.id)) {
      return res.status(400).json({ status: false, message: 'Cannot use own referral code' });
    }

    const user = await User.findById(req.user.id);
    if (user.referredBy) {
      return res.status(400).json({ status: false, message: 'Referral code already applied' });
    }

    user.referredBy = referrer._id;
    user.coins += reward;
    await user.save();
    await recordCoin({ userId: user._id, coin: reward, type: CoinHistory.COIN_TYPE.REFERRAL });

    referrer.coins += reward;
    await referrer.save();
    await recordCoin({ userId: referrer._id, coin: reward, type: CoinHistory.COIN_TYPE.REFERRAL });

    res.json({ status: true, message: 'Referral applied', data: { coins: user.coins, reward } });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 user/handleAdWatchReward?userId=&coinEarnedFromAd=
const handleAdWatchReward = async (req, res) => {
  try {
    const setting = await Setting.findOne();
    const maxAdPerDay = setting?.maxAdPerDay ?? 6;
    const today = new Date().toISOString().split('T')[0];

    const user = await User.findById(req.user.id);
    if (user.adWatchDate !== today) {
      user.adWatchCount = 0;
      user.adWatchDate = today;
    }
    if (user.adWatchCount >= maxAdPerDay) {
      return res.status(400).json({ status: false, message: 'Daily ad limit reached' });
    }

    const AdReward = require('../../models/AdReward');
    const adReward = await AdReward.findOne({ adLabel: req.query.adLabel || req.body?.adLabel });
    const earned = Number(req.query.coinEarnedFromAd || req.body?.coinEarnedFromAd || adReward?.coinEarnedFromAd || 0);
    if (!earned) {
      return res.status(400).json({ status: false, message: 'Oops! Invalid details!' });
    }

    user.coins += earned;
    user.rewardCoin = (user.rewardCoin || 0) + earned;
    user.adWatchCount += 1;
    await user.save();
    await recordCoin({ userId: user._id, coin: earned, type: CoinHistory.COIN_TYPE.AD_VIEW });

    res.json({
      status: true,
      message: 'Reward granted',
      data: { coins: user.coins, adWatchCount: user.adWatchCount, earned },
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
};

router.post('/handleAdWatchReward', clientUserAuth, handleAdWatchReward);
router.patch('/handleAdWatchReward', clientUserAuth, handleAdWatchReward);

module.exports = router;
