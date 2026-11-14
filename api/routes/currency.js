const express = require('express');
const Currency = require('../models/Currency');
const { adminAuth } = require('../middlewares/auth');

const router = express.Router();
router.use(adminAuth);

// 列表
router.get('/fetchCurrency', async (req, res) => {
  try {
    const data = await Currency.find().sort({ createdAt: -1 });
    res.json({ status: true, message: 'Currency fetch Successfully', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 新增
router.post('/create', async (req, res) => {
  try {
    const data = await Currency.create(req.body);
    res.json({ status: true, message: 'Currency created', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 更新（兼容路径参数与 ?currencyId= / body._id）
router.put('/update/:id', async (req, res) => {
  try {
    const data = await Currency.findByIdAndUpdate(req.params.id, req.body, { new: true });
    res.json({ status: true, message: 'Currency updated', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

router.put('/update', async (req, res) => {
  try {
    const currencyId = req.query.currencyId || req.body?._id || req.body?.currencyId;
    if (!currencyId) return res.json({ status: false, message: 'Oops ! Invalid details!' });
    const { _id, currencyId: _ignore, ...rest } = req.body || {};
    const data = await Currency.findByIdAndUpdate(currencyId, rest, { new: true });
    if (!data) return res.json({ status: false, message: 'Currency not found' });
    res.json({ status: true, message: 'Currency updated successfully', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 删除（兼容路径参数与 ?currencyId=）
router.delete('/delete/:id', async (req, res) => {
  try {
    await Currency.findByIdAndDelete(req.params.id);
    res.json({ status: true, message: 'Currency deleted' });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

router.delete('/delete', async (req, res) => {
  try {
    const data = await Currency.findByIdAndDelete(req.query.currencyId);
    if (!data) return res.json({ status: false, message: 'Currency not found' });
    res.json({ status: true, message: 'Currency deleted successfully' });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 设为默认（兼容路径参数与 ?currencyId=）
router.put('/setdefault/:id', async (req, res) => {
  try {
    await Currency.updateMany({}, { isDefault: false });
    const data = await Currency.findByIdAndUpdate(req.params.id, { isDefault: true }, { new: true });
    res.json({ status: true, message: 'Default currency set', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

router.put('/setdefault', async (req, res) => {
  try {
    await Currency.updateMany({}, { isDefault: false });
    const data = await Currency.findByIdAndUpdate(req.query.currencyId, { isDefault: true }, { new: true });
    if (!data) return res.json({ status: false, message: 'Currency not found' });
    res.json({ status: true, message: 'Default currency set successfully', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
