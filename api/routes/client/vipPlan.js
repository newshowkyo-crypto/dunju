const express = require('express');
const VipPlan = require('../../models/VipPlan');
const PaymentHistory = require('../../models/PaymentHistory');
const User = require('../../models/User');
const Setting = require('../../models/Setting');
const { formatDate, genUniqueId } = require('../../utils/coin');
const { clientOptionalAuth, clientUserAuth } = require('../../middlewares/auth');

const router = express.Router();

// 对齐原版 vipPlan/fetchVipPlanByUser
// 返回：{ status, message, vipPlan: [...] }
router.get('/fetchVipPlanByUser', clientOptionalAuth, async (req, res) => {
  try {
    const vipPlan = await VipPlan.find({ isActive: true }).sort({ price: 1 }).lean();
    res.json({ status: true, message: 'Success', vipPlan });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

const addVipDays = (plan) => {
  const expiry = new Date();
  if (plan.validityType === 'month') expiry.setMonth(expiry.getMonth() + plan.validity);
  else if (plan.validityType === 'year') expiry.setFullYear(expiry.getFullYear() + plan.validity);
  else expiry.setDate(expiry.getDate() + plan.validity);
  return expiry;
};

// 对齐原版 vipPlan/processStripeVipPayment
// [推测] 无密钥时为沙箱模式：直接开通 VIP
router.post('/processStripeVipPayment', clientUserAuth, async (req, res) => {
  try {
    const { vipPlanId, token } = req.body;
    const plan = await VipPlan.findById(vipPlanId);
    if (!plan) return res.status(404).json({ status: false, message: 'Plan not found' });

    const setting = await Setting.findOne();
    const stripeSecretKey = setting?.stripeSecretKey || process.env.STRIPE_SECRET_KEY;

    const activate = async (transactionId) => {
      const user = await User.findById(req.user.id);
      const expiry = addVipDays(plan);
      user.plan = plan.tags || 'vip';
      user.planExpiry = expiry;
      user.isVip = true;
      user.vipPlanEndDate = expiry;
      await user.save();
      await PaymentHistory.create({
        user: user._id,
        planType: 'vip',
        planId: plan._id,
        price: plan.price,
        offerPrice: plan.offerPrice || plan.price,
        paymentGateway: 'stripe',
        uniqueId: transactionId || genUniqueId(),
        date: formatDate(),
        status: 'success',
      });
      return user;
    };

    if (!stripeSecretKey) {
      const user = await activate(null);
      return res.json({
        status: true,
        message: 'VIP activated (sandbox)',
        data: { plan: user.plan, planExpiry: user.planExpiry },
      });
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
      await activate(paymentIntent.id);
    }

    res.json({ status: true, message: 'VIP processed', data: { paymentIntent } });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
