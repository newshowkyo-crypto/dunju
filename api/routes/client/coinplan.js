const express = require('express');
const CoinPlan = require('../../models/CoinPlan');
const PaymentHistory = require('../../models/PaymentHistory');
const CoinHistory = require('../../models/CoinHistory');
const { recordCoin, formatDate, genUniqueId } = require('../../utils/coin');
const User = require('../../models/User');
const Setting = require('../../models/Setting');
const { clientOptionalAuth, clientUserAuth } = require('../../middlewares/auth');

const router = express.Router();

// 对齐原版 coinplan/fetchCoinplanByUser
// 返回：{ status, message, data: [...] }
router.get('/fetchCoinplanByUser', clientOptionalAuth, async (req, res) => {
  try {
    const data = await CoinPlan.find({ isActive: true }).sort({ coin: 1 }).lean();
    res.json({ status: true, message: 'Retrive CoinPlan Successfully', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 coinplan/historyOfUser?start=&limit=&userId=
// 返回：{ status, message, data, total }
router.get('/historyOfUser', clientUserAuth, async (req, res) => {
  try {
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 50));
    const start = Math.max(1, parseInt(req.query.start, 10) || 1);
    const [data, total] = await Promise.all([
      PaymentHistory.find({ user: req.user.id })
        .sort({ createdAt: -1 })
        .skip((start - 1) * limit)
        .limit(limit)
        .lean(),
      PaymentHistory.countDocuments({ user: req.user.id }),
    ]);
    res.json({ status: true, message: 'Success', data, total });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 coinplan/processStripePayment
// [推测] 无密钥时为沙箱模式：直接发放金币并写入支付/金币历史
router.post('/processStripePayment', clientUserAuth, async (req, res) => {
  try {
    const { coinPlanId, token } = req.body;
    const plan = await CoinPlan.findById(coinPlanId);
    if (!plan) return res.status(404).json({ status: false, message: 'Plan not found' });

    const setting = await Setting.findOne();
    const stripeSecretKey = setting?.stripeSecretKey || process.env.STRIPE_SECRET_KEY;

    if (!stripeSecretKey) {
      const user = await User.findById(req.user.id);
      user.coins += plan.coin + plan.bonusCoin;
      user.purchasedCoin = (user.purchasedCoin || 0) + plan.coin + plan.bonusCoin;
      await user.save();
      await PaymentHistory.create({
        user: user._id,
        planType: 'coin',
        planId: plan._id,
        price: plan.price,
        offerPrice: plan.offerPrice || plan.price,
        coin: plan.coin,
        bonusCoin: plan.bonusCoin,
        paymentGateway: 'stripe',
        uniqueId: genUniqueId(),
        date: formatDate(),
        status: 'success',
      });
      await recordCoin({
        userId: user._id,
        coin: plan.coin + plan.bonusCoin,
        type: CoinHistory.COIN_TYPE.COIN_PLAN,
        price: plan.price,
        offerPrice: plan.offerPrice || plan.price,
        paymentGateway: 'stripe',
      });
      return res.json({ status: true, message: 'Payment success (sandbox)', data: { coins: user.coins } });
    }

    const stripe = require('stripe')(stripeSecretKey);
    const paymentIntent = await stripe.paymentIntents.create({
      amount: Math.round((plan.offerPrice || plan.price) * 100),
      currency: setting?.currency?.currencyCode || 'usd',
      payment_method: token,
      confirm: true,
      automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
    });

    if (paymentIntent.status === 'succeeded') {
      const user = await User.findById(req.user.id);
      user.coins += plan.coin + plan.bonusCoin;
      user.purchasedCoin = (user.purchasedCoin || 0) + plan.coin + plan.bonusCoin;
      await user.save();
      await PaymentHistory.create({
        user: user._id,
        planType: 'coin',
        planId: plan._id,
        price: plan.price,
        offerPrice: plan.offerPrice || plan.price,
        coin: plan.coin,
        bonusCoin: plan.bonusCoin,
        paymentGateway: 'stripe',
        uniqueId: paymentIntent.id || genUniqueId(),
        date: formatDate(),
        status: 'success',
      });
      await recordCoin({
        userId: user._id,
        coin: plan.coin + plan.bonusCoin,
        type: CoinHistory.COIN_TYPE.COIN_PLAN,
        price: plan.price,
        offerPrice: plan.offerPrice || plan.price,
        paymentGateway: 'stripe',
        uniqueId: paymentIntent.id,
      });
    }

    res.json({ status: true, message: 'Payment processed', data: { paymentIntent } });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
