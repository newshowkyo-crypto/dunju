const express = require('express');
const VipPlan = require('../../models/VipPlan');
const Setting = require('../../models/Setting');
const { clientOptionalAuth, clientUserAuth } = require('../../middlewares/auth');
const { CODES, sendClientError } = require('../../lib/client-errors');
// L24：报价附带展示币种（与后台/钱包同口径）
const { decoratePlanRow } = require('../../lib/market-display');
// L69：地区市场报价 + 结算准入（整数最小单位快照）
const {
  resolveDisplayMarket,
  findActiveOffers,
  prepareCheckout,
  loadSetting,
} = require('../../lib/market-quote');
// L25：先写待支付订单，再按订单报价创建支付意图；仅成功意图触发激活
const {
  reserveCheckout,
  attachPaymentIntent,
  markOrderTerminal,
} = require('../../services/order-service');
const { describePaymentIntent, decideFulfillment } = require('../../services/payments/stripe');
// L70：同步支付成功与 webhook 共用同一履约路径（先写权益，再置订单 success）
const { fulfillOrder } = require('../../services/payments/fulfill');

const router = express.Router();

// 对齐原版 vipPlan/fetchVipPlanByUser
// 返回：{ status, message, vipPlan: [...] }
router.get('/fetchVipPlanByUser', clientOptionalAuth, async (req, res) => {
  try {
    const setting = await loadSetting();
    const [vipPlan, ctx] = await Promise.all([
      // Membership fulfillment grants time only. Legacy bonusCoin is not a granted benefit.
      VipPlan.find({ isActive: true }).select('-bonusCoin').sort({ price: 1 }).lean(),
      resolveDisplayMarket({ req, setting }),
    ]);
    let offers = new Map();
    if (ctx.market) {
      offers = await findActiveOffers({
        marketId: ctx.market._id,
        currencyCode: ctx.market.quoteCurrencyCode,
        productType: 'vip',
        productIds: vipPlan.map((row) => row._id),
      });
    }
    const decorated = await Promise.all(
      vipPlan.map((row) =>
        decoratePlanRow(row, ctx.currency, {
          offer: offers.get(String(row._id)),
          // 已配置但被撤销的市场同样不再提供报价：显式不可售，绝不回退伪造金额。
          marketConfigured: !!ctx.market || ctx.revoked === true,
        })
      )
    );
    res.json({ status: true, message: 'Success', vipPlan: decorated });
  } catch (err) {
    sendClientError(res, 500, CODES.INTERNAL_ERROR, err.message);
  }
});

// 对齐原版 vipPlan/processStripeVipPayment
// L16：先经结算准入策略（开关/套餐/币种/地区/适配器）再创建支付；
// 未配置或关闭时直接拒绝，不再自动开通 VIP。模拟发货仅来自隔离测试适配器。
router.post('/processStripeVipPayment', clientUserAuth, async (req, res) => {
  try {
    const { vipPlanId, token, currency } = req.body;
    const plan = await VipPlan.findById(vipPlanId);
    if (!plan) return sendClientError(res, 404, CODES.PLAN_NOT_FOUND, 'Plan not found');

    const setting = await Setting.findOne();
    const gate = await prepareCheckout({ req, setting, plan, kind: 'vip', currency });
    if (!gate.ok) {
      return sendClientError(res, gate.status, gate.code, gate.message);
    }

    // L25：待支付订单先落库；未成功前不开通 VIP
    const quote = gate.quote;
    const effective = Number(plan.offerPrice > 0 ? plan.offerPrice : plan.price);
    const { order, replay, invalid } = await reserveCheckout({
      userId: req.user.id,
      productType: 'vip',
      productId: String(plan._id),
      currencyCode: quote.currencyCode,
      amountMinor: quote.chargeAmountMinor,
      offerAmountMinor: quote.offerAmountMinor,
      price: Number(plan.price) || 0,
      offerPrice: effective || 0,
      gateway: gate.adapter.type,
      marketId: quote.market?._id || null,
      offerPriceId: quote.offerPrice?._id || null,
      priceVersion: quote.priceVersion || 1,
      benefits: quote.benefits,
    }, req.body.checkoutAttempt);
    if (invalid) return sendClientError(res, 400, CODES.INVALID_REQUEST_ID, 'Invalid checkout attempt');
    if (replay) return res.json({ status: true, data: replay });
    const orderId = String(order._id);

    let intent;
    try {
      intent = await gate.adapter.createPaymentIntent({
        amount: gate.amount,
        currency: gate.currency,
        metadata: { orderId, userId: String(req.user.id), productType: 'vip' },
        idempotencyKey: `checkout:${order.uniqueId}`,
        body: {
          amount: gate.amount,
          currency: gate.currency,
          metadata: { orderId, userId: String(req.user.id), productType: 'vip' },
          payment_method: token,
          confirm: true,
          automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
        },
      });
    } catch (err) {
      await markOrderTerminal(order, 'failed');
      return sendClientError(res, 502, CODES.PAYMENT_GATEWAY_ERROR, 'Payment gateway error', {
        data: { orderId, payment_state: 'failed' },
      });
    }

    await attachPaymentIntent(order, { paymentIntentId: intent.id });
    const described = describePaymentIntent(intent);
    const baseData = {
      orderId,
      paymentIntent: { id: intent.id, status: intent.status },
      payment_state: described.state,
    };

    switch (decideFulfillment(described)) {
      case 'fulfill': {
        // L70：与 webhook 同一路径：先写入并可核验 VIP 权益，再把订单置 success。
        const granted = await fulfillOrder(order, intent);
        const user = granted.user || {};
        return res.json({
          status: true,
          message: gate.adapter.type === 'sandbox' ? 'VIP activated (sandbox)' : 'VIP activated',
          data: { ...baseData, plan: user.plan, planExpiry: user.planExpiry },
        });
      }
      case 'mark-failed':
        await markOrderTerminal(order, 'failed');
        return sendClientError(
          res,
          200,
          CODES.PAYMENT_DECLINED,
          described.message || 'Payment failed',
          { data: baseData }
        );
      case 'mark-canceled':
        await markOrderTerminal(order, 'canceled');
        return sendClientError(res, 200, CODES.PAYMENT_CANCELED, 'Payment canceled', { data: baseData });
      default:
        if (described.state === 'requires_action') {
          return res.json({
            status: true,
            message: 'Authentication required',
            requires_action: true,
            payment_intent_client_secret: described.clientSecret,
            data: baseData,
          });
        }
        return res.json({ status: true, message: 'Payment processing', data: baseData });
    }
  } catch (err) {
    sendClientError(res, 500, CODES.INTERNAL_ERROR, err.message);
  }
});

module.exports = router;
