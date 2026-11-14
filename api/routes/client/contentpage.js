const express = require('express');
const ContentPage = require('../../models/ContentPage');
const { clientAuth } = require('../../middlewares/auth');

const router = express.Router();

// 对齐原版 contentpage/retrieveContentPages
// 返回：{ status, data: [{ name, title, icon, description, sortOrder }] }
// 线上原版实测（2026-11-14）：共 5 页、sort 均为 0，接口按 createdAt 倒序返回
// （Disclaimer → Playback → Benefits → Contact → Team），移动端页脚按该顺序渲染。
router.get('/retrieveContentPages', clientAuth, async (req, res) => {
  try {
    const data = await ContentPage.find({ isActive: true })
      .sort({ sortOrder: 1, createdAt: -1 })
      .lean();
    res.json({ status: true, data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
