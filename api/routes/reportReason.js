const express = require('express');
const ReportReason = require('../models/ReportReason');
const { adminAuth } = require('../middlewares/auth');

const { validId } = require('../lib/read-policy');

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

// Presets must be valid input to the client report form.
async function saveReason(req, res) {
  const id = req.params.id || req.query.reportReasonId || req.body?.reportReasonId;
  const raw = req.body?.data?.title ?? req.body?.title;
  const title = typeof raw === 'string' && raw.trim();
  if (!title || title.length > 500 || (req.method === 'PUT' && !validId(id))) {
    return res.status(400).json({ status: false, message: 'Invalid report reason' });
  }
  try {
    const data = req.method === 'POST' ? await ReportReason.create({ title })
      : await ReportReason.findByIdAndUpdate(id, { title }, { new: true, runValidators: true });
    if (!data) return res.status(404).json({ status: false, message: 'Report reason not found' });
    res.json({ status: true, message: 'Report reason saved', data });
  } catch {
    res.status(500).json({ status: false, message: 'Unable to save report reason' });
  }
}
router.post('/store', saveReason);
router.put('/update/:id', saveReason);
router.put('/update', saveReason);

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
