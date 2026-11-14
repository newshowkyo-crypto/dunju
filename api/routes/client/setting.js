const express = require('express');
const Setting = require('../../models/Setting');
const { clientAuth } = require('../../middlewares/auth');

const router = express.Router();

// 对齐原版 setting/retrieveSettingsForUser
// 返回：{ status, message, setting }
router.get('/retrieveSettingsForUser', clientAuth, async (req, res) => {
  try {
    const setting = await Setting.findOne();
    if (!setting) return res.status(404).json({ status: false, message: 'Setting not found' });
    res.json({ status: true, message: 'Setting fetch Successfully', setting });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
