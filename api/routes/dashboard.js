const express = require('express');
const User = require('../models/User');
const MovieSeries = require('../models/MovieSeries');
const ShortVideo = require('../models/ShortVideo');
const Category = require('../models/Category');
const PaymentHistory = require('../models/PaymentHistory');
// L27：后台收入按实收、退款与币种汇总（未知币种不入结算）
const { financialSummary } = require('../services/payments/reconcile');
// L46：归因收入汇总（与订单实收核对）
const { revenueByChannel } = require('../services/attribution');
const { adminAuth } = require('../middlewares/auth');

const router = express.Router();
router.use(adminAuth);

// [推测] 原版后台 dashboardCount：startDate / endDate 仅校验存在（"All" 表示不限）
function buildRange(startDate, endDate) {
  const match = {};
  const toDate = (v, end) => {
    if (!v || v === 'All') return null;
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) return null;
    if (end) d.setHours(23, 59, 59, 999);
    return d;
  };
  const s = toDate(startDate, false);
  const e = toDate(endDate, true);
  if (s || e) {
    match.createdAt = {};
    if (s) match.createdAt.$gte = s;
    if (e) match.createdAt.$lte = e;
  }
  return match;
}

// 统计卡片
router.get('/dashboardCount', async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    if (!startDate || !endDate) {
      return res.json({ status: false, message: 'Oops ! Invalid details!' });
    }
    const range = buildRange(startDate, endDate);
    const [totalUsers, totalCategory, totalMovieSeries, totalShortVideos, revenueAgg, finance] =
      await Promise.all([
        User.countDocuments(range),
        Category.countDocuments(),
        MovieSeries.countDocuments(range),
        ShortVideo.countDocuments(range),
        PaymentHistory.aggregate([
          { $match: { status: 'success', ...range } },
          { $group: { _id: null, sum: { $sum: '$price' } } },
        ]),
        financialSummary({
          startAt: range.createdAt?.$gte || null,
          endAt: range.createdAt?.$lte || null,
        }),
      ]);
    res.json({
      status: true,
      message: 'Retrieve dashboard count.',
      data: {
        totalUsers,
        totalCategory,
        totalMovieSeries,
        totalShortVideos,
        // [推测] 原版无提现入口，该计数恒为 0
        totalWithdrawRequests: 0,
        // 兼容原版口径：成功流水的标价合计（未扣退款/拒付）
        totalRevenue: revenueAgg[0]?.sum || 0,
        // L27：按币种的实收/退款/拒付/净额（仅 currencyProven=true 的订单）
        netRevenueByCurrency: finance.byCurrency,
        recognizedCurrencies: finance.currencies,
      },
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 图表分析（Users / revenue）
router.get('/chartAnalytic', async (req, res) => {
  try {
    const { startDate, endDate, type } = req.query;
    if (!startDate || !endDate) {
      return res.json({ status: false, message: 'Oops ! Invalid details!' });
    }
    const range = buildRange(startDate, endDate);
    const dayKey = { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } };

    if (type === 'User') {
      const chartAnalyticOfUsers = await User.aggregate([
        { $match: range },
        { $group: { _id: dayKey, count: { $sum: 1 } } },
        { $sort: { _id: 1 } },
      ]);
      return res.json({ status: true, message: 'Success', chartAnalyticOfUsers });
    }

    if (type === 'revenue') {
      // [推测] 原版 revenue 图表项与 users 同构（{_id, count}），count 承载金额
      const chartAnalyticOfRevenue = await PaymentHistory.aggregate([
        { $match: { status: 'success', ...range } },
        { $group: { _id: dayKey, count: { $sum: '$price' } } },
        { $sort: { _id: 1 } },
      ]);
      return res.json({ status: true, message: 'Success', chartAnalyticOfRevenue });
    }

    return res.json({ status: false, message: 'type must be passed valid.' });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// L46：归因收入汇总（与订单实收逐单核对，差异进 mismatches）
router.get('/attributionSummary', async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    if (!startDate || !endDate) {
      return res.json({ status: false, message: 'Oops ! Invalid details!' });
    }
    const range = buildRange(startDate, endDate);
    const data = await revenueByChannel({
      startAt: range.createdAt?.$gte || null,
      endAt: range.createdAt?.$lte || null,
    });
    res.json({ status: true, message: 'Retrieve attribution summary.', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
