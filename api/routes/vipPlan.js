const express = require('express');
const VipPlan = require('../models/VipPlan');
const { adminAuth } = require('../middlewares/auth');

const router = express.Router();
router.use(adminAuth);

// 列表（原版用 start/limit；兼容 page）
router.get('/retriveVipPlan', async (req, res) => {
  try {
    const page = Number(req.query.start) || Number(req.query.page) || 1;
    const limit = Math.max(1, Number(req.query.limit) || 20);
    const skip = (page - 1) * limit;
    const total = await VipPlan.countDocuments();
    const data = await VipPlan.find().sort({ createdAt: -1 }).skip(skip).limit(limit);
    res.json({ status: true, message: 'Retrive VIP plan Successfully', total, data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 详情
router.get('/getById/:id', async (req, res) => {
  try {
    const data = await VipPlan.findById(req.params.id);
    res.json({ status: true, message: 'Success', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 新增
router.post('/storeVipPlan', async (req, res) => {
  try {
    const data = await VipPlan.create(req.body);
    res.json({ status: true, message: 'VipPlan created', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 更新
router.put('/updateVipPlan/:id', async (req, res) => {
  try {
    const data = await VipPlan.findByIdAndUpdate(req.params.id, req.body, { new: true });
    res.json({ status: true, message: 'VipPlan updated', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 删除
router.delete('/delete/:id', async (req, res) => {
  try {
    await VipPlan.findByIdAndDelete(req.params.id);
    res.json({ status: true, message: 'VipPlan deleted' });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 启用开关（兼容路径参数与 vipPlanId 查询参数）
router.put('/isActiveOrNot/:id', async (req, res) => {
  try {
    const plan = await VipPlan.findById(req.params.id);
    if (!plan) return res.status(404).json({ status: false, message: 'Not found' });
    plan.isActive = !plan.isActive;
    await plan.save();
    res.json({ status: true, message: 'Updated', data: plan });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

router.put('/isActiveOrNot', async (req, res) => {
  try {
    const plan = await VipPlan.findById(req.query.vipPlanId);
    if (!plan) return res.json({ status: false, message: 'VIP plan not found' });
    plan.isActive = !plan.isActive;
    await plan.save();
    res.json({ status: true, message: 'Updated successfully.', data: plan });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 历史
// 原版合约：vipPlan/fetchVipPlanHistory?start=&limit=&startDate=&endDate=&userId=
// → {status:true, message:'Success', totalHistory, totalAdminEarnings, history}
router.get('/fetchVipPlanHistory', async (req, res) => {
  try {
    const PaymentHistory = require('../models/PaymentHistory');
    const User = require('../models/User');
    const { start = 1, limit = 20, startDate = 'All', endDate = 'All', userId = '' } = req.query;
    const page = Math.max(1, Number(start) || 1);
    const size = Math.max(1, Number(limit) || 20);

    const match = { planType: 'vip', status: 'success' };
    if (startDate && startDate !== 'All') match.createdAt = { $gte: new Date(startDate) };
    if (endDate && endDate !== 'All') {
      const end = new Date(endDate);
      end.setHours(23, 59, 59, 999);
      match.createdAt = { ...(match.createdAt || {}), $lte: end };
    }
    if (userId) match.user = userId;

    const rows = await PaymentHistory.find(match).sort({ createdAt: -1 });
    const totalAdminEarnings = rows.reduce((s, r) => s + (r.price || 0), 0);

    const planIds = [...new Set(rows.map((r) => String(r.planId)).filter((p) => p && p !== 'null'))];
    const plans = planIds.length ? await VipPlan.find({ _id: { $in: planIds } }).lean() : [];
    const planMap = Object.fromEntries(plans.map((p) => [String(p._id), p]));
    const userIds = [...new Set(rows.map((r) => String(r.user)))];
    const users = userIds.length ? await User.find({ _id: { $in: userIds } }).lean() : [];
    const userMap = Object.fromEntries(users.map((u) => [String(u._id), u]));

    const history = rows
      .map((r) => {
        const u = userMap[String(r.user)] || {};
        const p = planMap[String(r.planId)] || {};
        return {
          _id: r._id,
          uniqueId: r.uniqueId,
          username: u.name || '',
          name: u.name || '',
          paymentGateway: r.paymentGateway,
          price: r.price,
          offerPrice: r.offerPrice,
          validity: p.validity ?? '',
          validityType: p.validityType ?? '',
          date: r.date || r.createdAt,
          createdAt: r.createdAt,
        };
      })
      .slice((page - 1) * size, page * size);

    res.json({ status: true, message: 'Success', totalHistory: rows.length, totalAdminEarnings, history });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
