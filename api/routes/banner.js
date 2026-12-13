const express = require('express');
const Banner = require('../models/Banner');
const { adminAuth } = require('../middlewares/auth');

const router = express.Router();
router.use(adminAuth);

// 列表（原版合约：{data:[{_id,image,isActive}]}）
router.get('/getBanner', async (req, res) => {
  try {
    const data = await Banner.find().sort({ createdAt: -1 });
    res.json({ status: true, message: 'Retrive Banner Successfully', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 新增
router.post('/createBanner', async (req, res) => {
  try {
    const { image, isActive = true } = req.body;
    if (!image) return res.json({ status: false, message: 'Oops ! Invalid details!' });
    const data = await Banner.create({ image, isActive });
    res.json({ status: true, message: 'Banner created successfully', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 更新
router.patch('/updateBanner', async (req, res) => {
  try {
    const bannerId = req.query.bannerId || req.body?._id || req.body?.bannerId;
    if (!bannerId) return res.json({ status: false, message: 'Oops ! Invalid details!' });
    const rest = {};
    if (typeof req.body?.image === 'string' && req.body.image.trim()) rest.image = req.body.image.trim();
    if (typeof req.body?.isActive === 'boolean') rest.isActive = req.body.isActive;
    if (!Object.keys(rest).length) return res.status(400).json({ status: false, message: 'Invalid banner' });
    const data = await Banner.findByIdAndUpdate(bannerId, rest, { new: true });
    if (!data) return res.json({ status: false, message: 'Banner not found' });
    res.json({ status: true, message: 'Banner updated successfully', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 启用开关
router.patch('/isActive', async (req, res) => {
  try {
    const banner = await Banner.findById(req.query.bannerId);
    if (!banner) return res.json({ status: false, message: 'Banner not found' });
    banner.isActive = !banner.isActive;
    await banner.save();
    res.json({ status: true, message: 'Banner status updated successfully', data: banner });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 删除
router.delete('/deleteBanner', async (req, res) => {
  try {
    const data = await Banner.findByIdAndDelete(req.query.bannerId);
    if (!data) return res.json({ status: false, message: 'Banner not found' });
    res.json({ status: true, message: 'Banner deleted successfully' });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
