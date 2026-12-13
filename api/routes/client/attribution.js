'use strict';

/**
 * L46 归因事件上报（客户端）。
 *
 * 只接受浏览器侧事件类型；server_success/refund 仅由服务端在验签履约/网关退款后写入，
 * 避免客户端伪造转化。事件以 eventId 幂等，网络重试不得产生重复记录。
 */

const express = require('express');
const AttributionEvent = require('../../models/AttributionEvent');
const { clientOptionalAuth } = require('../../middlewares/auth');
const { recordEvent } = require('../../services/attribution');

const router = express.Router();

const CLIENT_TYPES = new Set(['landing', 'play', 'paywall', 'order', 'retention']);
const ALLOWED_KEYS = ['eventId', 'type', 'channel', 'orderId', 'amountMinor', 'currencyCode'];

router.post('/event', clientOptionalAuth, async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const illegal = Object.keys(body).filter((k) => !ALLOWED_KEYS.includes(k));
    if (illegal.length) {
      return res.status(400).json({ status: false, message: `不允许的字段：${illegal.join(',')}` });
    }
    if (!CLIENT_TYPES.has(body.type)) {
      // 服务端转化（server_success/refund）不接受客户端上报
      return res.status(400).json({ status: false, message: '非法的归因事件类型' });
    }

    const result = await recordEvent({
      eventId: body.eventId,
      type: body.type,
      userId: req.user?.id || null,
      channel: body.channel,
      orderId: body.orderId,
      amountMinor: body.amountMinor,
      currencyCode: body.currencyCode,
    });

    res.json({
      status: true,
      message: 'ok',
      data: {
        eventId: result.record.eventId,
        stored: !result.duplicate,
        duplicate: !!result.duplicate,
        reason: result.reason || '',
      },
    });
  } catch (err) {
    res.status(400).json({ status: false, message: err.message });
  }
});

module.exports = router;
