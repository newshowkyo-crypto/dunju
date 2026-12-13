'use strict';

/**
 * L26 Stripe Webhook：以原始报文验签，交给 fulfill 幂等履约。
 * 挂载在 express.json 之前（app.js），body 为 Buffer。
 */
const express = require('express');
const { constructWebhookEvent, handlePaymentEvent } = require('../services/payments/fulfill');
// G1：Webhook 密钥读取运行时投影，后台启用即可生效。
const { runtimeValue } = require('../lib/runtime-credentials');

const router = express.Router();

router.post('/', async (req, res) => {
  const secretKey = runtimeValue('payment', 'stripeSecretKey', 'STRIPE_SECRET_KEY').trim();
  const webhookSecret = runtimeValue('payment', 'stripeWebhookSecret', 'STRIPE_WEBHOOK_SECRET').trim();
  if (!secretKey || !webhookSecret) {
    return res.status(500).json({ status: false, message: 'Webhook is not configured' });
  }

  let event;
  try {
    event = constructWebhookEvent({
      body: Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body || {})),
      signature: req.headers['stripe-signature'],
      secret: webhookSecret,
    });
  } catch (err) {
    return res.status(400).json({ status: false, message: 'Invalid signature' });
  }

  try {
    const result = await handlePaymentEvent(event);
    return res.json({ ...result, status: true, received: true });
  } catch (err) {
    // 履约异常：返回 500 让 Stripe 按官方重试策略重投；事件已记录 failed 可追踪
    return res.status(500).json({ status: false, message: err?.message || 'Webhook failed' });
  }
});

module.exports = router;
