const express = require('express');
const mongoose = require('mongoose');
const CoinPlan = require('../../models/CoinPlan');
const PaymentHistory = require('../../models/PaymentHistory');
const Setting = require('../../models/Setting');
const { clientOptionalAuth, clientUserAuth } = require('../../middlewares/auth');
const { CODES, sendClientError } = require('../../lib/client-errors');
// L24：报价与历史流水附带展示币种（与后台/钱包同口径）
const { loadSiteCurrency, decoratePlanRow, decorateHistoryRow } = require('../../lib/market-display');
// L69：地区市场报价 + 结算准入（整数最小单位快照）
const {
  resolveDisplayMarket,
  findActiveOffers,
  prepareCheckout,
  loadSetting,
} = require('../../lib/market-quote');
// L25：先写待支付订单，再按订单报价创建支付意图；意图状态收敛后决定是否履约
const {
  reserveCheckout,
  checkoutOrderId,
  attachPaymentIntent,
  markOrderTerminal,
  describeOrderPayment,
} = require('../../services/order-service');
const { describePaymentIntent, decideFulfillment } = require('../../services/payments/stripe');
// L70：同步支付成功与 webhook 共用同一履约路径（先写权益，再置订单 success）
const { fulfillOrder } = require('../../services/payments/fulfill');
const Order = require('../../models/Order');

const router = express.Router();

// 对齐原版 coinplan/fetchCoinplanByUser
// 返回：{ status, message, data: [...] }
router.get('/fetchCoinplanByUser', clientOptionalAuth, async (req, res) => {
  try {
    const setting = await loadSetting();
    const [data, ctx] = await Promise.all([
      CoinPlan.find({ isActive: true }).sort({ coin: 1 }).lean(),
      resolveDisplayMarket({ req, setting }),
    ]);
    let offers = new Map();
    if (ctx.market) {
      offers = await findActiveOffers({
        marketId: ctx.market._id,
        currencyCode: ctx.market.quoteCurrencyCode,
        productType: 'coin',
        productIds: data.map((row) => row._id),
      });
    }
    const decorated = await Promise.all(
      data.map((row) =>
        decoratePlanRow(row, ctx.currency, {
          offer: offers.get(String(row._id)),
          // 已配置但被撤销的市场同样不再提供报价：显式不可售，绝不回退伪造金额。
          marketConfigured: !!ctx.market || ctx.revoked === true,
        })
      )
    );
    res.json({ status: true, message: 'Retrive CoinPlan Successfully', data: decorated });
  } catch (err) {
    sendClientError(res, 500, CODES.INTERNAL_ERROR, err.message);
  }
});

// 对齐原版 coinplan/historyOfUser?start=&limit=&userId=
// 返回：{ status, message, data, total }
router.get('/historyOfUser', clientUserAuth, async (req, res) => {
  try {
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 50));
    const start = Math.max(1, parseInt(req.query.start, 10) || 1);
    const [data, total, currency] = await Promise.all([
      PaymentHistory.find({ user: req.user.id })
        .sort({ createdAt: -1 })
        .skip((start - 1) * limit)
        .limit(limit)
        .lean(),
      PaymentHistory.countDocuments({ user: req.user.id }),
      loadSiteCurrency(),
    ]);
    const decorated = await Promise.all(
      data.map((row) => decorateHistoryRow(row, req.user.id, currency))
    );
    res.json({ status: true, message: 'Success', data: decorated, total });
  } catch (err) {
    sendClientError(res, 500, CODES.INTERNAL_ERROR, err.message);
  }
});

// 对齐原版 coinplan/processStripePayment
// L16：先经结算准入策略（开关/套餐/币种/地区/适配器）；未配置或关闭时直接拒绝。
// L25：先把待支付订单落库，再按该订单报价创建支付意图并关联；只有成功意图才履约。
router.post('/processStripePayment', clientUserAuth, async (req, res) => {
  try {
    const { coinPlanId, token, currency } = req.body;
    const plan = await CoinPlan.findById(coinPlanId);
    if (!plan) return sendClientError(res, 404, CODES.PLAN_NOT_FOUND, 'Plan not found');

    const setting = await Setting.findOne();
    const gate = await prepareCheckout({ req, setting, plan, kind: 'coin', currency });
    if (!gate.ok) {
      return sendClientError(res, gate.status, gate.code, gate.message);
    }

    const quote = gate.quote;
    const effective = Number(plan.offerPrice > 0 ? plan.offerPrice : plan.price);
    const { order, replay, invalid } = await reserveCheckout({
      userId: req.user.id,
      productType: 'coin',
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

    const intentParams = {
      amount: gate.amount,
      currency: gate.currency,
      metadata: { orderId, userId: String(req.user.id), productType: 'coin' },
      idempotencyKey: `checkout:${order.uniqueId}`,
      body: {
        amount: gate.amount,
        currency: gate.currency,
        metadata: { orderId, userId: String(req.user.id), productType: 'coin' },
        payment_method: token,
        confirm: true,
        automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
      },
    };

    let intent;
    try {
      intent = await gate.adapter.createPaymentIntent(intentParams);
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
        // L70：与 webhook 同一路径：权益写入并可核验后才把订单置 success；
        // 同一 paymentIntent 重放只入账一次。
        const credited = await fulfillOrder(order, intent);
        return res.json({
          status: true,
          message: gate.adapter.type === 'sandbox' ? 'Payment success (sandbox)' : 'Payment succeeded',
          data: { ...baseData, coins: credited.user?.coins ?? 0 },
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
        return res.json({
          status: true,
          message: 'Payment processing',
          data: baseData,
        });
    }
  } catch (err) {
    sendClientError(res, 500, CODES.INTERNAL_ERROR, err.message);
  }
});

// L25：客户端独立查询支付状态（不依赖下单接口的返回）。
router.get('/fetchPaymentStatus', clientUserAuth, async (req, res) => {
  try {
    const orderId = req.query.checkoutAttempt !== undefined
      ? checkoutOrderId(req.user.id, req.query.checkoutAttempt)
      : req.query.orderId;
    if (!orderId || !mongoose.Types.ObjectId.isValid(String(orderId))) {
      return sendClientError(res, 400, CODES.INVALID_ORDER_ID, 'Invalid orderId');
    }
    const order = await Order.findOne({ _id: orderId, user: req.user.id }).lean();
    if (!order) return sendClientError(res, 404, CODES.ORDER_NOT_FOUND, 'Order not found');
    res.json({ status: true, message: 'Success', data: describeOrderPayment(order) });
  } catch (err) {
    sendClientError(res, 500, CODES.INTERNAL_ERROR, err.message);
  }
});

module.exports = router;
