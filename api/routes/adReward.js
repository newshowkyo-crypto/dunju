const express = require('express');
const AdReward = require('../models/AdReward');
const { adminAuth } = require('../middlewares/auth');

const router = express.Router();
router.use(adminAuth);

// 列表
router.get('/getAdReward', async (req, res) => {
  try {
    const data = await AdReward.find().sort({ adDisplayInterval: 1 });
    res.json({ status: true, message: 'Retrive AdRewardCoin Successfully', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 新增
router.post('/storeAdReward', async (req, res) => {
  try {
    const data = await AdReward.create(req.body);
    res.json({ status: true, message: 'AdReward created', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 更新（兼容原版：body {adRewardId, adLabel, adDisplayInterval, coinEarnedFromAd}）
router.put('/updateAdReward/:id', async (req, res) => {
  try {
    const data = await AdReward.findByIdAndUpdate(req.params.id, req.body, { new: true });
    res.json({ status: true, message: 'AdReward updated', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

router.put('/updateAdReward', async (req, res) => {
  try {
    const { adRewardId, adLabel, adDisplayInterval, coinEarnedFromAd } = req.body;
    if (!adRewardId) return res.json({ status: false, message: 'Oops ! Invalid details!' });
    const data = await AdReward.findByIdAndUpdate(
      adRewardId,
      { adLabel, adDisplayInterval, coinEarnedFromAd },
      { new: true }
    );
    if (!data) return res.json({ status: false, message: 'AdReward not found' });
    res.json({ status: true, message: 'AdReward updated successfully', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 删除（兼容原版：?adRewardId=）
router.delete('/deleteAdReward/:id', async (req, res) => {
  try {
    await AdReward.findByIdAndDelete(req.params.id);
    res.json({ status: true, message: 'AdReward deleted' });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

router.delete('/deleteAdReward', async (req, res) => {
  try {
    const data = await AdReward.findByIdAndDelete(req.query.adRewardId);
    if (!data) return res.json({ status: false, message: 'AdReward not found' });
    res.json({ status: true, message: 'AdReward deleted successfully' });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
