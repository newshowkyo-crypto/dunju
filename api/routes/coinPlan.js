const express = require('express');
const CoinPlan = require('../models/CoinPlan');
const { adminAuth } = require('../middlewares/auth');

const router = express.Router();
router.use(adminAuth);

// 列表（原版用 start/limit；兼容 page）
router.get('/get', async (req, res) => {
  try {
    const page = Number(req.query.start) || Number(req.query.page) || 1;
    const limit = Math.max(1, Number(req.query.limit) || 20);
    const skip = (page - 1) * limit;
    const total = await CoinPlan.countDocuments();
    const data = await CoinPlan.find().sort({ coin: 1 }).skip(skip).limit(limit);
    res.json({ status: true, message: 'Retrive CoinPlan Successfully', total, data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 详情
router.get('/getById/:id', async (req, res) => {
  try {
    const data = await CoinPlan.findById(req.params.id);
    res.json({ status: true, message: 'Success', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 新增
router.post('/store', async (req, res) => {
  try {
    const data = await CoinPlan.create(req.body);
    res.json({ status: true, message: 'CoinPlan created', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 更新
router.put('/update/:id', async (req, res) => {
  try {
    const data = await CoinPlan.findByIdAndUpdate(req.params.id, req.body, { new: true });
    res.json({ status: true, message: 'CoinPlan updated', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 删除
router.delete('/delete/:id', async (req, res) => {
  try {
    await CoinPlan.findByIdAndDelete(req.params.id);
    res.json({ status: true, message: 'CoinPlan deleted' });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 启用开关（兼容路径参数与 coinPlanId 查询参数）
router.put('/handleSwitch/:id', async (req, res) => {
  try {
    const plan = await CoinPlan.findById(req.params.id);
    if (!plan) return res.status(404).json({ status: false, message: 'Not found' });
    plan.isActive = !plan.isActive;
    await plan.save();
    res.json({ status: true, message: 'Updated', data: plan });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

router.put('/handleSwitch', async (req, res) => {
  try {
    const plan = await CoinPlan.findById(req.query.coinPlanId);
    if (!plan) return res.json({ status: false, message: 'Coin plan not found' });
    plan.isActive = !plan.isActive;
    await plan.save();
    res.json({ status: true, message: 'Updated successfully.', data: plan });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 历史记录
// 原版合约：coinPlan/fetchCoinplanHistory?start=&limit=&startDate=&endDate=&userId=
// → {status:true, message:'Success', totalHistory, totalAdminEarnings, history}
// 带 userId 时 history=[{ name, coinPlanPurchase:[...] }]；否则按用户聚合
router.get('/fetchCoinplanHistory', async (req, res) => {
  try {
    const PaymentHistory = require('../models/PaymentHistory');
    const User = require('../models/User');
    const { start = 1, limit = 20, startDate = 'All', endDate = 'All', userId = '' } = req.query;
    const page = Math.max(1, Number(start) || 1);
    const size = Math.max(1, Number(limit) || 20);

    const match = { planType: 'coin', status: 'success' };
    if (startDate && startDate !== 'All') match.createdAt = { $gte: new Date(startDate) };
    if (endDate && endDate !== 'All') {
      const end = new Date(endDate);
      end.setHours(23, 59, 59, 999);
      match.createdAt = { ...(match.createdAt || {}), $lte: end };
    }
    if (userId) match.user = userId;

    const rows = await PaymentHistory.find(match).sort({ createdAt: -1 });
    const totalAdminEarnings = rows.reduce((s, r) => s + (r.price || 0), 0);

    let history;
    if (userId) {
      const user = await User.findById(userId).lean();
      history = [
        {
          name: user?.name || '',
          coinPlanPurchase: rows.map((r) => ({
            _id: r._id,
            uniqueId: r.uniqueId,
            price: r.price,
            coin: r.coin,
            bonusCoin: r.bonusCoin,
            date: r.date || r.createdAt,
            createdAt: r.createdAt,
          })),
        },
      ];
    } else {
      const byUser = new Map();
      for (const r of rows) {
        const key = String(r.user);
        if (!byUser.has(key)) {
          byUser.set(key, { _id: key, totalPurchases: 0, amountSpent: 0, createdAt: r.createdAt });
        }
        const g = byUser.get(key);
        g.totalPurchases += 1;
        g.amountSpent += r.price || 0;
      }
      const users = await User.find({ _id: { $in: [...byUser.keys()] } }).lean();
      const nameMap = Object.fromEntries(users.map((u) => [String(u._id), u.name]));
      history = [...byUser.values()]
        .map((g) => ({ ...g, name: nameMap[g._id] || '' }))
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .slice((page - 1) * size, page * size);
    }

    res.json({
      status: true,
      message: 'Success',
      totalHistory: userId ? rows.length : byUserSize(rows),
      totalAdminEarnings,
      history,
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

function byUserSize(rows) {
  return new Set(rows.map((r) => String(r.user))).size;
}

module.exports = router;
