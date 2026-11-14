const express = require('express');
const User = require('../models/User');
const MovieSeries = require('../models/MovieSeries');
const ShortVideo = require('../models/ShortVideo');
const Category = require('../models/Category');
const PaymentHistory = require('../models/PaymentHistory');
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
    const [totalUsers, totalCategory, totalMovieSeries, totalShortVideos, revenueAgg] = await Promise.all([
      User.countDocuments(range),
      Category.countDocuments(),
      MovieSeries.countDocuments(range),
      ShortVideo.countDocuments(range),
      PaymentHistory.aggregate([
        { $match: { status: 'success', ...range } },
        { $group: { _id: null, sum: { $sum: '$price' } } },
      ]),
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
        totalRevenue: revenueAgg[0]?.sum || 0,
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

module.exports = router;
