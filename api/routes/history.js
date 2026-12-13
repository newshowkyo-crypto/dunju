const { parseDateWindow, dateRangeFilter, parsePage, validId } = require('../lib/read-policy');
const express = require('express');
const CoinHistory = require('../models/CoinHistory');
const PaymentHistory = require('../models/PaymentHistory');
const { adminAuth } = require('../middlewares/auth');

const router = express.Router();
router.use(adminAuth);

// Payment entries record benefits granted. They can predate migrated orders,
// so they remain searchable separately and do not contribute to net revenue.
router.get('/entries', async (req, res) => {
  const { userId, kind, productType } = req.query;
  const range = parseDateWindow(req.query);
  const { start, limit } = parsePage(req.query, { defaultLimit: 20 });
  const allowed = ['start', 'limit', 'startDate', 'endDate', 'userId', 'productType', 'kind'];
  if (Object.entries(req.query).some(([key, value]) => !allowed.includes(key) || typeof value !== 'string')
    || !range.ok || !Number.isSafeInteger(start * limit)
    || !['coins', 'payments'].includes(kind)
    || (kind === 'coins' && !userId)
    || (userId && (typeof userId !== 'string' || !validId(userId)))
    || (productType && !['coin', 'vip'].includes(productType))) {
    return res.status(400).json({ status: false, message: 'Invalid filters' });
  }
  const coins = kind === 'coins';
  const model = coins ? CoinHistory : PaymentHistory;
  const filter = {};
  if (userId) filter[coins ? 'userId' : 'user'] = userId;
  if (range.startAt) filter.createdAt = dateRangeFilter(range);
  if (!coins) filter.planType = productType || { $in: ['coin', 'vip'] };
  try {
    const [total, rows] = await Promise.all([
      model.countDocuments(filter),
      model.find(filter)
        .select(coins ? 'coin type createdAt uniqueId'
          : 'user planType createdAt uniqueId status paymentGateway coin bonusCoin planExpiry')
        .sort({ createdAt: -1, _id: -1 }).skip((start - 1) * limit).limit(limit).lean(),
    ]);
    res.set('Cache-Control', 'private, no-store');
    res.json({ status: true, data: { total, rows } });
  } catch {
    res.status(500).json({ status: false, message: 'Failed to retrieve entries' });
  }
});

// 金币交易记录（原版合约：?startDate=&endDate=&userId=）
router.get('/retrieveUserCoinTransactions', async (req, res) => {
  try {
    const { startDate = 'All', endDate = 'All', userId = '' } = req.query;
    const filter = {};
    if (userId) filter.userId = userId;
    if (startDate && startDate !== 'All') filter.createdAt = { $gte: new Date(startDate) };
    if (endDate && endDate !== 'All') {
      const end = new Date(endDate);
      end.setHours(23, 59, 59, 999);
      filter.createdAt = { ...(filter.createdAt || {}), $lte: end };
    }
    const rows = await CoinHistory.find(filter).sort({ createdAt: -1 });
    res.json({
      status: true,
      message: 'Success',
      data: rows.map((r) => ({
        _id: r._id,
        uniqueId: r.uniqueId || '',
        coin: r.coin,
        type: r.type,
        date: r.date || r.createdAt,
      })),
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 推荐记录（原版合约：?startDate=&endDate=&userId=）
router.get('/retrieveUserReferralRecords', async (req, res) => {
  try {
    const { startDate = 'All', endDate = 'All', userId = '' } = req.query;
    const filter = { planType: 'referral' };
    if (userId) filter.user = userId;
    if (startDate && startDate !== 'All') filter.createdAt = { $gte: new Date(startDate) };
    if (endDate && endDate !== 'All') {
      const end = new Date(endDate);
      end.setHours(23, 59, 59, 999);
      filter.createdAt = { ...(filter.createdAt || {}), $lte: end };
    }
    const rows = await PaymentHistory.find(filter)
      .populate('user', 'name email')
      .sort({ createdAt: -1 });
    res.json({
      status: true,
      message: 'Success',
      data: rows.map((r) => ({
        _id: r._id,
        uniqueId: r.uniqueId || '',
        name: (r.user && r.user.name) || '',
        email: (r.user && r.user.email) || '',
        coin: r.coin,
        price: r.price,
        date: r.createdAt,
      })),
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
