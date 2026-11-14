const express = require('express');
const Setting = require('../models/Setting');
const Currency = require('../models/Currency');
const { adminAuth } = require('../middlewares/auth');

const router = express.Router();
router.use(adminAuth);

// 获取设置
router.get('/fetchSettingByAdmin', async (req, res) => {
  try {
    let setting = await Setting.findOne();
    if (!setting) {
      const defaultCurrency = await Currency.findOne({ isDefault: true });
      setting = await Setting.create({
        currency: defaultCurrency
          ? {
              name: defaultCurrency.name,
              symbol: defaultCurrency.symbol,
              countryCode: defaultCurrency.countryCode,
              currencyCode: defaultCurrency.currencyCode,
              isDefault: true,
            }
          : { name: 'USD', symbol: '$', countryCode: 'USA', currencyCode: 'USD', isDefault: true },
      });
    }
    res.json({ status: true, message: 'Setting fetch Successfully', data: setting });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 更新设置（兼容原版：?settingId=）
router.put('/updateSetting', async (req, res) => {
  try {
    const settingId = req.query.settingId;
    const setting = settingId ? await Setting.findById(settingId) : await Setting.findOne();
    if (!setting) return res.json({ status: false, message: 'Setting not found' });
    Object.assign(setting, req.body);
    await setting.save();
    res.json({ status: true, message: 'Setting updated successfully', data: setting });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 通用开关（兼容原版：?settingId=&type=，切换 setting[type] 布尔值）
router.put('/handleSwitch', async (req, res) => {
  try {
    const settingId = req.query.settingId;
    const setting = settingId ? await Setting.findById(settingId) : await Setting.findOne();
    if (!setting) return res.json({ status: false, message: 'Setting not found' });
    if (req.query.type) {
      const field = req.query.type;
      setting[field] = !setting[field];
    } else if (req.body?.type) {
      const field = req.body.type;
      setting[field] = !setting[field];
    } else {
      const { field, value } = req.body;
      setting[field] = value;
    }
    await setting.save();
    res.json({ status: true, message: 'Setting updated successfully', data: setting });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 存储开关（兼容原版：?settingId=&type=，切换 setting.storage[type]）
router.put('/handleStorageSwitch', async (req, res) => {
  try {
    const settingId = req.query.settingId;
    const setting = settingId ? await Setting.findById(settingId) : await Setting.findOne();
    if (!setting) return res.json({ status: false, message: 'Setting not found' });
    if (req.query.type) {
      const field = req.query.type;
      setting.storage[field] = !setting.storage[field];
    } else {
      const { awsS3, digitalOcean, local } = req.body;
      setting.storage = { awsS3, digitalOcean, local };
    }
    await setting.save();
    res.json({ status: true, message: 'Storage updated successfully', data: setting });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
