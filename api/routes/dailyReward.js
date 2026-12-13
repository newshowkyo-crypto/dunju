const express = require('express');
const DailyReward = require('../models/DailyReward');
const { adminAuth } = require('../middlewares/auth');

const router = express.Router();
router.use(adminAuth);

function handleError(res, err) {
  if (err.code === 11000) return res.status(409).json({ status: false, message: 'Reward day already exists' });
  if (err.name === 'ValidationError' || err.name === 'CastError') {
    return res.status(400).json({ status: false, message: 'Invalid reward day or amount' });
  }
  res.status(500).json({ status: false, message: 'Could not process daily reward' });
}

// 列表
router.get('/getDailyReward', async (req, res) => {
  try {
    const data = await DailyReward.find().sort({ day: 1 });
    res.json({ status: true, message: 'Retrive DailyRewardCoin Successfully', data });
  } catch (err) {
    handleError(res, err);
  }
});

// 新增
router.post('/storeDailyReward', async (req, res) => {
  try {
    const { day, dailyRewardCoin } = req.body;
    const data = await DailyReward.create({ day, dailyRewardCoin });
    res.json({ status: true, message: 'DailyReward created', data });
  } catch (err) {
    handleError(res, err);
  }
});

// 更新（兼容原版：body {dailyRewardCoinId, dailyRewardCoin}）
router.put('/updateDailyReward/:id', async (req, res) => {
  try {
    const { day, dailyRewardCoin } = req.body;
    const data = await DailyReward.findByIdAndUpdate(req.params.id, { day, dailyRewardCoin }, { new: true, runValidators: true });
    if (!data) return res.status(404).json({ status: false, message: 'DailyReward not found' });
    res.json({ status: true, message: 'DailyReward updated', data });
  } catch (err) {
    handleError(res, err);
  }
});

router.put('/updateDailyReward', async (req, res) => {
  try {
    const { dailyRewardCoinId, dailyRewardCoin } = req.body;
    if (!dailyRewardCoinId) return res.json({ status: false, message: 'Oops ! Invalid details!' });
    const data = await DailyReward.findByIdAndUpdate(dailyRewardCoinId, { dailyRewardCoin }, { new: true, runValidators: true });
    if (!data) return res.json({ status: false, message: 'DailyReward not found' });
    res.json({ status: true, message: 'DailyReward updated successfully', data });
  } catch (err) {
    handleError(res, err);
  }
});

// 删除（兼容原版：?dailyRewardCoinId=）
router.delete('/deleteDailyReward/:id', async (req, res) => {
  try {
    await DailyReward.findByIdAndDelete(req.params.id);
    res.json({ status: true, message: 'DailyReward deleted' });
  } catch (err) {
    handleError(res, err);
  }
});

router.delete('/deleteDailyReward', async (req, res) => {
  try {
    const data = await DailyReward.findByIdAndDelete(req.query.dailyRewardCoinId);
    if (!data) return res.json({ status: false, message: 'DailyReward not found' });
    res.json({ status: true, message: 'DailyReward deleted successfully' });
  } catch (err) {
    handleError(res, err);
  }
});

module.exports = router;
