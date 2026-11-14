const express = require('express');
const { adminAuth } = require('../middlewares/auth');

const router = express.Router();
router.use(adminAuth);

// [推测] 通知模块：原版用于推送/站内信，此处提供占位接口
router.get('/get', async (req, res) => {
  res.json({ status: true, message: 'Success', data: [] });
});

router.post('/store', async (req, res) => {
  res.json({ status: true, message: 'Notification created', data: req.body });
});

module.exports = router;
