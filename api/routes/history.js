const express = require('express');
const CoinHistory = require('../models/CoinHistory');
const PaymentHistory = require('../models/PaymentHistory');
const { adminAuth } = require('../middlewares/auth');

const router = express.Router();
router.use(adminAuth);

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
