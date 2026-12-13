const express = require('express');
const AdReward = require('../models/AdReward');
const { adminAuth } = require('../middlewares/auth');

const router = express.Router();
router.use(adminAuth);

function handleError(res, err) {
  if (err.name === 'ValidationError' || err.name === 'CastError') {
    return res.status(400).json({ status: false, message: 'Invalid ad reward' });
  }
  res.status(500).json({ status: false, message: 'Could not process ad reward' });
}

// 列表
router.get('/getAdReward', async (req, res) => {
  try {
    const data = await AdReward.find().sort({ adDisplayInterval: 1 });
    res.json({ status: true, message: 'Retrive AdRewardCoin Successfully', data });
  } catch (err) {
    handleError(res, err);
  }
});

// 新增
router.post('/storeAdReward', async (req, res) => {
  try {
    const { adLabel, adDisplayInterval, coinEarnedFromAd } = req.body;
    const data = await AdReward.create({ adLabel, adDisplayInterval, coinEarnedFromAd });
    res.json({ status: true, message: 'AdReward created', data });
  } catch (err) {
    handleError(res, err);
  }
});

// 更新（兼容原版：body {adRewardId, adLabel, adDisplayInterval, coinEarnedFromAd}）
router.put(['/updateAdReward/:id', '/updateAdReward'], async (req, res) => {
  try {
    const adRewardId = req.params.id || req.body.adRewardId;
    const { adLabel, adDisplayInterval, coinEarnedFromAd } = req.body;
    if (!adRewardId) return res.json({ status: false, message: 'Oops ! Invalid details!' });
    const data = await AdReward.findByIdAndUpdate(
      adRewardId,
      { adLabel, adDisplayInterval, coinEarnedFromAd },
      { new: true, runValidators: true }
    );
    if (!data) return res.json({ status: false, message: 'AdReward not found' });
    res.json({ status: true, message: 'AdReward updated successfully', data });
  } catch (err) {
    handleError(res, err);
  }
});

// 删除（兼容原版：?adRewardId=）
router.delete('/deleteAdReward/:id', async (req, res) => {
  try {
    await AdReward.findByIdAndDelete(req.params.id);
    res.json({ status: true, message: 'AdReward deleted' });
  } catch (err) {
    handleError(res, err);
  }
});

router.delete('/deleteAdReward', async (req, res) => {
  try {
    const data = await AdReward.findByIdAndDelete(req.query.adRewardId);
    if (!data) return res.json({ status: false, message: 'AdReward not found' });
    res.json({ status: true, message: 'AdReward deleted successfully' });
  } catch (err) {
    handleError(res, err);
  }
});

module.exports = router;
