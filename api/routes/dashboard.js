const express = require('express');
const AttributionEvent = require('../models/AttributionEvent');
const User = require('../models/User');
const MovieSeries = require('../models/MovieSeries');
const ShortVideo = require('../models/ShortVideo');
const Category = require('../models/Category');
const PaymentHistory = require('../models/PaymentHistory');
const Order = require('../models/Order');
const { currencyScale } = require('../lib/market-pricing');
// L27：后台收入按实收、退款与币种汇总（未知币种不入结算）
const { financialSummary } = require('../services/payments/reconcile');
// L46：归因收入汇总（与订单实收核对）
const { revenueByChannel } = require('../services/attribution');
const { failedEpisodes } = require('../services/failed-episodes');
const { buildAvailabilityQuery } = require('../lib/catalog-search');
const { describePaymentOptions } = require('../lib/checkout-policy');
const { describeWebCheckout } = require('../lib/payment-providers');
const { runtimeValue } = require('../lib/runtime-credentials');
const { resolveMailChannel } = require('../lib/mailer');
const Setting = require('../models/Setting');
const Report = require('../models/Report');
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
    if (end) d.setUTCHours(23, 59, 59, 999);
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

// 浏览器上报的活动次数。仅汇总类型，不返回访客、订单或渠道标识。
router.get('/activitySummary', async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const validDay = (v) => v === 'All' || (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
      && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v);
    if (!validDay(startDate) || !validDay(endDate) ||
      (startDate !== 'All' && endDate !== 'All' && startDate > endDate)) {
      return res.status(400).json({ status: false, message: 'Invalid reporting period' });
    }
    const types = AttributionEvent.CLIENT_TYPES;
    const rows = await AttributionEvent.aggregate([
      { $match: { ...buildRange(startDate, endDate), type: { $in: types } } },
      { $group: { _id: '$type', count: { $sum: 1 } } },
    ]);
    const data = Object.fromEntries(types.map((type) => [type, 0]));
    for (const row of rows) data[row._id] = row.count;
    res.json({ status: true, data });
  } catch {
    res.status(500).json({ status: false, message: 'Activity unavailable' });
  }
});

// 全站即时数据，独立于收入时段。只读配置，不触发建站、发信、扣款或供应商测试。
router.get('/operations', async (_req, res) => {
  try {
    const [reports, failures, titles, setting] = await Promise.all([
      Report.countDocuments({ status: 'open' }),
      failedEpisodes({}, [{ $count: 'total' }]),
      MovieSeries.countDocuments(buildAvailabilityQuery({ strictUnknown: true })),
      Setting.findOne({}).select('contactEmail stripeSwitch stripePublishableKey').lean(),
    ]);
    const web = describeWebCheckout(setting, describePaymentOptions(setting).stripe.enabled);
    const webhook = Boolean(runtimeValue('payment', 'stripeWebhookSecret', 'STRIPE_WEBHOOK_SECRET').trim());
    res.json({ status: true, data: {
      reports, failed: failures[0]?.total || 0, titles,
      support: Boolean(setting?.contactEmail?.trim()),
      mail: Boolean(resolveMailChannel().configured),
      checkout: !web.enabled ? 'off' : !webhook ? 'webhook' : web.mode === 'live' ? 'live' : 'test',
    } });
  } catch {
    res.status(500).json({ status: false, message: 'Operations unavailable' });
  }
});

// 统计卡片
router.get('/dashboardCount', async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    if (!startDate || !endDate) {
      return res.json({ status: false, message: 'Oops ! Invalid details!' });
    }
    const range = buildRange(startDate, endDate);
    const [totalUsers, totalCategory, totalMovieSeries, totalShortVideos, revenueAgg, finance, unverifiedOrders] =
      await Promise.all([
        User.countDocuments(range),
        Category.countDocuments(),
        MovieSeries.countDocuments(range),
        ShortVideo.countDocuments(range),
        PaymentHistory.aggregate([
          { $match: { status: 'success', ...range } },
          { $group: { _id: '$currencyCode', sum: { $sum: '$price' } } },
        ]),
        financialSummary({
          startAt: range.createdAt?.$gte || null,
          endAt: range.createdAt?.$lte || null,
          includeDaily: true,
        }),
        Order.countDocuments({ ...range, currencyProven: { $ne: true }, status: { $in: ['success', 'refunded'] } }),
      ]);
    for (const code of finance.currencies) finance.byCurrency[code].scale = currencyScale(code);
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
        // 仅兼容单一币种旧流水。多币种不提供跨币种标价合计。
        totalRevenue: revenueAgg.length > 1 ? null : revenueAgg[0]?.sum || 0,
        unverifiedOrders,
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
      const finance = await financialSummary({
        startAt: range.createdAt?.$gte, endAt: range.createdAt?.$lte, includeDaily: true,
      });
      const chartAnalyticOfRevenue = finance.currencies.flatMap((currencyCode) => {
        const row = finance.byCurrency[currencyCode];
        const scale = currencyScale(currencyCode);
        return Object.entries(row.dailyNetMinor || {}).map(([_id, netMinor]) => ({
          _id, currencyCode, netMinor, count: scale === null ? null : netMinor / 10 ** scale,
        }));
      }).sort((a, b) => a._id.localeCompare(b._id));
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
