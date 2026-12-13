const express = require('express');
const Order = require('../models/Order');
const RefundRecord = require('../models/RefundRecord');
const { adminAuth } = require('../middlewares/auth');
const reconcile = require('../services/payments/reconcile');
const fulfill = require('../services/payments/fulfill');
const attribution = require('../services/attribution');
const { toMinorUnits } = require('../lib/market-pricing');

const router = express.Router();
router.use(adminAuth);

const INVALID_DETAILS = { status: false, message: 'Oops ! Invalid details!' };

function operatorFrom(req) {
  // L70：操作人一律取自会话，不回退客户端 body，审计链不可伪造。
  const admin = req.admin || {};
  return String(admin.username || admin.name || admin.id || '');
}

async function findOrder({ orderId, paymentIntentId }) {
  if (orderId) return Order.findById(orderId).lean();
  if (paymentIntentId) return Order.findOne({ paymentIntentId }).lean();
  return null;
}

// L70：金额按订单币种 ISO 4217 小数位换算（JPY/VND 零小数位不乘 100）。
function toMinor(value, field, currencyCode = '') {
  const raw = Number(value);
  if (!Number.isFinite(raw) || raw <= 0) throw new Error(`Invalid ${field}`);
  const code = String(currencyCode || '').toUpperCase();
  const minor = toMinorUnits(code, raw);
  if (minor == null) return Math.round(raw * 100);
  return minor;
}

function refundErrorCode(err, fallback = 400) {
  if (err && Number.isInteger(err.statusCode)) return err.statusCode;
  return /exceeds|not proven|no payment intent|refund.*(failed|declined|canceled)/i.test(
    String(err?.message || '')
  )
    ? 400
    : 500;
}

// 财务汇总：按币种给出实收、退款、拒付与净额
router.get('/summary', async (req, res) => {
  try {
    const { startDate = 'All', endDate = 'All' } = req.query;
    const parse = (v, end) => {
      if (!v || v === 'All') return null;
      const d = new Date(v);
      if (Number.isNaN(d.getTime())) return null;
      if (end) d.setHours(23, 59, 59, 999);
      return d;
    };
    const data = await reconcile.financialSummary({
      startAt: parse(startDate, false),
      endAt: parse(endDate, true),
    });
    res.json({ status: true, message: 'Success', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 退款登记：预留在途额度→受理网关→成功才反权益；幂等键去重，超退拒绝
router.post('/refunds', async (req, res) => {
  try {
    const { orderId, paymentIntentId, reason = '', idempotencyKey = '' } = req.body || {};
    const order = await findOrder({ orderId, paymentIntentId });
    if (!order) return res.status(404).json({ status: false, message: 'Order not found' });

    let amountMinor = Math.floor(Number(req.body?.amountMinor));
    if (!Number.isFinite(amountMinor) || amountMinor <= 0) {
      if (req.body?.amount != null) amountMinor = toMinor(req.body.amount, 'amount', order.currencyCode);
      else return res.json(INVALID_DETAILS);
    }

    const result = await reconcile.applyRefund({
      order,
      amountMinor,
      reason,
      operator: operatorFrom(req),
      idempotencyKey,
    });
    res.json({ status: true, message: 'Success', ...result });
  } catch (err) {
    const code = refundErrorCode(err, /gateway/i.test(String(err.message)) ? 502 : 400);
    res.status(code).json({ status: false, message: err.message });
  }
});

// L70：失败退款原幂等键重试（不新建记录、不重复占用额度）。
router.post('/refunds/:id/retry', async (req, res) => {
  try {
    const record = await RefundRecord.findById(req.params.id).lean();
    if (!record) return res.status(404).json({ status: false, message: 'Refund not found' });
    const result = await reconcile.retryRefund({
      record,
      operator: operatorFrom(req),
      note: req.body?.reason || '',
    });
    res.json({ status: true, message: 'Success', ...result });
  } catch (err) {
    const code = refundErrorCode(err, /gateway/i.test(String(err.message)) ? 502 : 400);
    res.status(code).json({ status: false, message: err.message });
  }
});

// L70：向网关查询在途退款并按真实结果收敛（不本地推断成功）。
router.post('/refunds/:id/refresh', async (req, res) => {
  try {
    const record = await RefundRecord.findById(req.params.id).lean();
    if (!record) return res.status(404).json({ status: false, message: 'Refund not found' });
    const result = await reconcile.refreshRefund({ record });
    res.json({ status: true, message: 'Success', ...result });
  } catch (err) {
    const code = refundErrorCode(err, /gateway/i.test(String(err.message)) ? 502 : 400);
    res.status(code).json({ status: false, message: err.message });
  }
});

// L70：中断恢复——认领超过阈值的陈旧 pending 支付事件并重放履约（幂等，只发放一次）。
router.post('/events/recover', async (req, res) => {
  try {
    const result = await fulfill.recoverStalePaymentEvents({
      olderThanMs: Number(req.body?.olderThanMs) > 0 ? Number(req.body.olderThanMs) : undefined,
      limit: Number(req.body?.limit) > 0 ? Number(req.body.limit) : undefined,
    });
    res.json({ status: true, message: 'Success', data: result });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// L84：归因台账与财务事实核对报告（缺失/金额币种不一致/未知历史）。
router.get('/attribution/report', async (req, res) => {
  try {
    const { startDate = 'All', endDate = 'All' } = req.query;
    const parse = (v, end) => {
      if (!v || v === 'All') return null;
      const d = new Date(v);
      if (Number.isNaN(d.getTime())) return null;
      if (end) d.setHours(23, 59, 59, 999);
      return d;
    };
    const data = await attribution.attributionLedgerReport({
      startAt: parse(startDate, false),
      endAt: parse(endDate, true),
    });
    res.json({ status: true, message: 'Success', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// L84：服务端转化缺失补偿（仅 server_success/refund；幂等，只记一次）。
router.post('/attribution/compensate', async (req, res) => {
  try {
    const data = await attribution.compensateMissingAttribution({
      limit: Number(req.body?.limit) > 0 ? Number(req.body.limit) : undefined,
    });
    res.json({ status: true, message: 'Success', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// L84：存量重复 conversionKey 迁移（收敛为一条并重建唯一约束）。
router.post('/attribution/migrate-dedup', async (req, res) => {
  try {
    const data = await attribution.migrateAttributionDedup();
    res.json({ status: true, message: 'Success', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 人工登记拒付
router.post('/disputes', async (req, res) => {
  try {
    const { orderId, paymentIntentId, reason = '', providerDisputeId = '', eventId = '' } =
      req.body || {};
    const order = await findOrder({ orderId, paymentIntentId });
    if (!order) return res.status(404).json({ status: false, message: 'Order not found' });

    let amountMinor = Math.floor(Number(req.body?.amountMinor));
    if (!Number.isFinite(amountMinor) || amountMinor <= 0) {
      if (req.body?.amount != null) amountMinor = toMinor(req.body.amount, 'amount', order.currencyCode);
      else return res.json(INVALID_DETAILS);
    }

    const result = await reconcile.recordDispute({
      order,
      amountMinor,
      reason,
      providerDisputeId,
      eventId,
      operator: operatorFrom(req),
    });
    res.json({ status: true, message: 'Success', ...result });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 拒付裁决：won 恢复实收；lost 扣回金币权益（如可扣）
router.post('/disputes/:id/resolve', async (req, res) => {
  try {
    const result = await reconcile.resolveDispute({
      disputeId: req.params.id,
      outcome: req.body?.outcome,
      note: req.body?.note || '',
      operator: operatorFrom(req),
    });
    res.json({ status: true, message: 'Success', ...result });
  } catch (err) {
    const code = /not found|must be/i.test(err.message) ? 400 : 500;
    res.status(code).json({ status: false, message: err.message });
  }
});

// 人工复核待办
router.get('/reviews', async (req, res) => {
  try {
    const ReconcileReview = require('../models/ReconcileReview');
    const filter = {};
    if (req.query.subjectType) filter.subjectType = req.query.subjectType;
    if (req.query.status) filter.status = req.query.status;
    const rows = await ReconcileReview.find(filter).sort({ createdAt: -1 }).limit(200).lean();
    res.json({ status: true, message: 'Success', data: rows });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

router.post('/reviews', async (req, res) => {
  try {
    const { subjectType, subjectId, note = '' } = req.body || {};
    if (!subjectType || !subjectId) return res.json(INVALID_DETAILS);
    const review = await reconcile.createReview({
      subjectType,
      subjectId,
      note,
      operator: req.body?.operator || '',
    });
    res.json({ status: true, message: 'Success', review });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

router.post('/reviews/:id/resolve', async (req, res) => {
  try {
    const ReconcileReview = require('../models/ReconcileReview');
    const review = await ReconcileReview.findById(req.params.id).lean();
    if (!review) return res.status(404).json({ status: false, message: 'Review not found' });
    if (review.status === 'resolved') {
      return res.json({ status: true, message: 'Success', duplicate: true, review });
    }
    const updated = await ReconcileReview.findByIdAndUpdate(
      req.params.id,
      {
        $set: {
          status: 'resolved',
          resolvedAt: new Date(),
          note: req.body?.note || review.note,
          operator: req.body?.operator || review.operator,
        },
      },
      { new: true }
    ).lean();
    res.json({ status: true, message: 'Success', duplicate: false, review: updated });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 日终核对：本地口径 vs 模拟网关账单，输出差异报告（JSON / CSV）
router.post('/reconciliation/daily', async (req, res) => {
  try {
    const { date, gatewayBill = null, format = 'json' } = req.body || {};
    if (!date) return res.json(INVALID_DETAILS);
    const report = await reconcile.dailyReconciliation({ date, gatewayBill });
    if (format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      return res.send(reconcile.toCsv(report));
    }
    res.json({ status: true, message: 'Success', data: report });
  } catch (err) {
    res.status(400).json({ status: false, message: err.message });
  }
});

module.exports = router;
