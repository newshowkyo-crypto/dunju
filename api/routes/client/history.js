const express = require('express');
const CoinHistory = require('../../models/CoinHistory');
const PaymentHistory = require('../../models/PaymentHistory');
const UnlockHistory = require('../../models/UnlockHistory');
const { clientUserAuth } = require('../../middlewares/auth');
const { parsePage, parseDateWindow, dateRangeFilter } = require('../../lib/read-policy');
// L24：历史流水附带展示币种（优先订单快照，未知旧记录显式标注）
const { loadSiteCurrency } = require('../../lib/market-display');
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
      filter.createdAt = dateRangeFilter(window);
    }
    const data = await CoinHistory.find(filter)
      .select('-bizKey -memo')
      .sort({ createdAt: -1, _id: -1 })
      .skip((start - 1) * limit)
      .limit(limit + 1)
      .lean();
    res.json({ status: true, message: 'Retrive coin history for that user.', hasMore: data.length > limit, data: data.slice(0, limit) });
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
        .sort({ createdAt: -1, _id: -1 })
        .skip((start - 1) * limit)
        .limit(limit + 1)
        .lean(),
      loadSiteCurrency(),
    ]);
    const page = data.slice(0, limit);
    // 一页批量匹配旧订单号和支付意图，避免逐条查库。退款只关联当前账户的订单。
    const ids = page.map((row) => row.uniqueId).filter(Boolean);
    const orders = ids.length ? await Order.find({
      user: userId, $or: [{ uniqueId: { $in: ids } }, { paymentIntentId: { $in: ids } }],
    }).select('uniqueId paymentIntentId amountMinor chargedAmountMinor currencyCode currencyProven').lean() : [];
    const byId = new Map(orders.map((o) => [o.uniqueId, o]));
    const byIntent = new Map(orders.map((o) => [o.paymentIntentId, o]));
    const refunds = orders.length ? await RefundRecord.aggregate([
      { $match: { status: 'succeeded', orderId: { $in: orders.map((o) => o._id) } } },
      { $group: { _id: '$orderId', total: { $sum: '$amountMinor' } } },
    ]) : [];
    const refundedById = new Map(refunds.map((r) => [String(r._id), r.total]));
    const withRefund = page.map((row) => {
      const order = row.uniqueId && (byId.get(row.uniqueId) || byIntent.get(row.uniqueId));
      const refunded = order ? refundedById.get(String(order._id)) || 0 : 0;
      const gross = order?.chargedAmountMinor || order?.amountMinor || row.amountMinor;
      const code = order?.currencyCode || row.currencyCode || currency.code;
      return {
        ...row,
        amountMinor: gross ?? null,
        displayCurrency: { code, symbol: code === currency.code ? currency.symbol : '', proven: !!order?.currencyProven },
        refundedAmountMinor: refunded,
        refundStatus: refunded <= 0 ? 'none' : gross > 0 && refunded >= gross ? 'full' : 'partial',
      };
    });
    res.json({ status: true, message: 'Retrieve all histories.', hasMore: data.length > limit, data: withRefund });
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
      .sort({ createdAt: -1, _id: -1 })
      .skip((start - 1) * limit)
      .limit(limit + 1)
      .lean();

    // 扁平化为原版合约
    const data = rows.slice(0, limit).map((r) => {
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
      hasMore: rows.length > limit,
      data,
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
