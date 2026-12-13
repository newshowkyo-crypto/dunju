const express = require('express');
const CoinHistory = require('../../models/CoinHistory');
const PaymentHistory = require('../../models/PaymentHistory');
const UnlockHistory = require('../../models/UnlockHistory');
const { clientUserAuth } = require('../../middlewares/auth');
const { parsePage, parseDateWindow } = require('../../lib/read-policy');
// L24：历史流水附带展示币种（优先订单快照，未知旧记录显式标注）
const { loadSiteCurrency, decorateHistoryRow } = require('../../lib/market-display');
// L27：钱包流水与退款台账对齐（附加已退金额/状态）
const RefundRecord = require('../../models/RefundRecord');
const Order = require('../../models/Order');

const router = express.Router();

const INVALID_DETAILS = { status: false, message: 'Oops ! Invalid details!' };

// L14：历史/流水属于私有数据——一律要求有效会话，且只读取会话主体自己的数据；
// 请求里传入的 userId 不再参与查询（旧前端链接的 userId 参数被安全忽略）。

// 对齐原版 history/fetchCoinHistoryByUser?userId=&startDate=&endDate=&start=&limit=
// 返回：{ status, message, data }（无 total）
router.get('/fetchCoinHistoryByUser', clientUserAuth, async (req, res) => {
  try {
    const userId = req.user.id;
    const { startDate, endDate } = req.query;
    // 原版要求 startDate / endDate 必须存在（值可为 "All"）
    if (!startDate || !endDate) {
      return res.json(INVALID_DETAILS);
    }
    const window = parseDateWindow({ startDate, endDate });
    if (!window.ok) {
      return res.status(400).json({ status: false, message: window.error });
    }
    const { start, limit } = parsePage(req.query, { defaultLimit: 50, maxLimit: 100 });
    const filter = { userId };
    if (window.startAt) {
      filter.createdAt = { $gte: window.startAt, $lte: window.endAt };
    }
    const data = await CoinHistory.find(filter)
      .sort({ createdAt: -1 })
      .skip((start - 1) * limit)
      .limit(limit)
      .lean();
    res.json({ status: true, message: 'Retrive coin history for that user.', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 history/fetchCoinplanHistoryOfUser?userId=&start=&limit=
// 返回：{ status, message, data }（无 total）
router.get('/fetchCoinplanHistoryOfUser', clientUserAuth, async (req, res) => {
  try {
    const userId = req.user.id;
    const { start, limit } = parsePage(req.query, { defaultLimit: 50, maxLimit: 100 });
    const [data, currency] = await Promise.all([
      PaymentHistory.find({ user: userId })
        .sort({ createdAt: -1 })
        .skip((start - 1) * limit)
        .limit(limit)
        .lean(),
      loadSiteCurrency(),
    ]);
    const decorated = await Promise.all(
      data.map((row) => decorateHistoryRow(row, userId, currency))
    );
    // L27：按支付意图汇总退款，保证钱包展示与订单/退款台账一致
    const intentIds = [...new Set(data.map((r) => String(r.uniqueId || '')).filter(Boolean))];
    let refundMap = new Map();
    let orderMap = new Map();
    if (intentIds.length) {
      const [refunds, orders] = await Promise.all([
        RefundRecord.aggregate([
          { $match: { status: 'succeeded', paymentIntentId: { $in: intentIds } } },
          { $group: { _id: '$paymentIntentId', total: { $sum: '$amountMinor' } } },
        ]),
        Order.find({ user: userId, paymentIntentId: { $in: intentIds } })
          .select('paymentIntentId amountMinor')
          .lean(),
      ]);
      refundMap = new Map(refunds.map((r) => [r._id, r.total]));
      orderMap = new Map(orders.map((o) => [String(o.paymentIntentId), o.amountMinor]));
    }
    const withRefund = decorated.map((row) => {
      const refunded = Number(refundMap.get(String(row.uniqueId || '')) || 0);
      const gross =
        Number(orderMap.get(String(row.uniqueId || ''))) || Math.round((row.price || 0) * 100);
      const refundStatus = refunded <= 0 ? 'none' : refunded >= gross ? 'full' : 'partial';
      return { ...row, refundedAmountMinor: refunded, refundStatus };
    });
    res.json({ status: true, message: 'Retrieve all histories.', data: withRefund });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 history/getEpisodeUnlockHistory?userId=&start=&limit=
// 返回：{ status, message, data: [{ _id, coin, uniqueId, date, name, episodeNumber }] }
router.get('/getEpisodeUnlockHistory', clientUserAuth, async (req, res) => {
  try {
    const userId = req.user.id;
    const { start, limit } = parsePage(req.query, { defaultLimit: 100, maxLimit: 100 });
    const rows = await UnlockHistory.find({ user: userId })
      .populate({
        path: 'shortVideo',
        select: 'episodeNumber movieSeries',
        populate: { path: 'movieSeries', select: 'name' },
      })
      .sort({ createdAt: -1 })
      .skip((start - 1) * limit)
      .limit(limit)
      .lean();

    // 扁平化为原版合约
    const data = rows.map((r) => {
      const video = r.shortVideo || {};
      return {
        _id: r._id,
        coin: Math.abs(r.coinSpent || 0),
        uniqueId: r.uniqueId || '',
        date: r.date || '',
        name: video.movieSeries?.name || '',
        episodeNumber: video.episodeNumber ?? '—',
      };
    });
    res.json({
      status: true,
      message: 'Successfully retrieved the episode unlock history for the specified user.',
      data,
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
