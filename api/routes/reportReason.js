const express = require('express');
const ReportReason = require('../models/ReportReason');
const { adminAuth } = require('../middlewares/auth');

const router = express.Router();
router.use(adminAuth);

// 列表
router.get('/get', async (req, res) => {
  try {
    const data = await ReportReason.find().sort({ createdAt: -1 });
    res.json({ status: true, message: 'Retrive reportReason Successfully', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 新增
router.post('/store', async (req, res) => {
  try {
    const data = await ReportReason.create(req.body);
    res.json({ status: true, message: 'ReportReason created', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 更新（兼容原版：?reportReasonId=，body {data:{title}} 或 {title}）
router.put('/update/:id', async (req, res) => {
  try {
    const data = await ReportReason.findByIdAndUpdate(req.params.id, req.body, { new: true });
    res.json({ status: true, message: 'ReportReason updated', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

router.put('/update', async (req, res) => {
  try {
    const reportReasonId = req.query.reportReasonId;
    if (!reportReasonId) return res.json({ status: false, message: 'Oops ! Invalid details!' });
    const title = req.body?.data?.title ?? req.body?.title;
    const data = await ReportReason.findByIdAndUpdate(reportReasonId, { title }, { new: true });
    if (!data) return res.json({ status: false, message: 'ReportReason not found' });
    res.json({ status: true, message: 'ReportReason updated successfully', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 删除（兼容原版：?reportReasonId=）
router.delete('/delete/:id', async (req, res) => {
  try {
    await ReportReason.findByIdAndDelete(req.params.id);
    res.json({ status: true, message: 'ReportReason deleted' });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

router.delete('/delete', async (req, res) => {
  try {
    const data = await ReportReason.findByIdAndDelete(req.query.reportReasonId);
    if (!data) return res.json({ status: false, message: 'ReportReason not found' });
    res.json({ status: true, message: 'ReportReason deleted successfully' });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
