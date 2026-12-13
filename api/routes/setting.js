const express = require('express');
const Setting = require('../models/Setting');
const Currency = require('../models/Currency');
const { adminAuth } = require('../middlewares/auth');
const {
  SETTING_BOOLEAN_SWITCHES,
  STORAGE_TYPES,
  pickSettingUpdate,
} = require('../lib/setting-policy');
const { validId } = require('../lib/read-policy');
// L30：后台支付页展示的渠道状态目录（与客户端同一份数据）
const { stripePublicKey, menuLocales } = require('../lib/public-settings');
const { runtimeValue, hasActiveCredential } = require('../lib/runtime-credentials');
const { resolveMailChannel } = require('../lib/mailer');
const { describeAdOptions } = require('../lib/ad-policy');
const { describePaymentProviders, describeWebCheckout } = require('../lib/payment-providers');

const router = express.Router();
router.use(adminAuth);

const INVALID_ID = { status: false, message: 'Invalid settingId !' };

// 旧版设置只允许替换密钥。读写响应都只包含字段是否已配置。
const WRITE_ONLY = [
  'privateKey', 'resendApiKey', 'stripeSecretKey', 'razorSecretKey',
  'awsAccessKey', 'awsSecretKey', 'doAccessKey', 'doSecretKey',
  'baiduApiKey', 'baiduSecretKey', 'baiduTranslateSecret',
  'aliyunTranslateAccessKeyId', 'aliyunTranslateAccessKeySecret',
];

function forAdmin(setting) {
  const data = setting.toObject();
  data.stripePublishableKey = stripePublicKey(data.stripePublishableKey);
  data.enabledLocales = menuLocales(data.enabledLocales);
  data.configuredSecrets = {};
  for (const key of WRITE_ONLY) {
    const value = data[key];
    data.configuredSecrets[key] = typeof value === 'string'
      ? Boolean(value.trim())
      : Boolean(value && Object.keys(value).length);
    delete data[key];
  }
  return data;
}

// 获取设置
router.get('/fetchSettingByAdmin', async (req, res) => {
  try {
    let setting = await Setting.findOne();
    if (!setting) {
      const defaultCurrency = await Currency.findOne({ isDefault: true });
      setting = await Setting.findOneAndUpdate({}, { $setOnInsert: {
        ...Setting.initialSwitches,
        currency: defaultCurrency
          ? {
              name: defaultCurrency.name,
              symbol: defaultCurrency.symbol,
              countryCode: defaultCurrency.countryCode,
              currencyCode: defaultCurrency.currencyCode,
              isDefault: true,
            }
          : { name: 'USD', symbol: '$', countryCode: 'USA', currencyCode: 'USD', isDefault: true },
      } }, { upsert: true, returnDocument: 'after' });
    }
    const data = forAdmin(setting);
    // Use the sending service's selection logic without exposing transport details.
    const mail = resolveMailChannel();
    data.mailChannel = mail.configured ? mail.channel : null;
    data.ads = describeAdOptions(setting);
    data.paymentProviders = describePaymentProviders(setting);
    const stripe = data.paymentProviders.find((provider) => provider.id === 'stripe');
    const web = describeWebCheckout(setting, stripe.purchasable);
    data.webCheckout = {
      ...web,
      source: web.source === 'runtime' && hasActiveCredential('payment', 'stripePublishableKey')
        ? 'credentials' : web.source,
      webhookConfigured: Boolean(runtimeValue('payment', 'stripeWebhookSecret', 'STRIPE_WEBHOOK_SECRET').trim()),
    };
    res.json({ status: true, message: 'Setting fetch Successfully', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 更新设置（兼容原版：?settingId=）
// L15：只接受白名单字段与合法类型，拒绝未知字段与非法取值。
router.put('/updateSetting', async (req, res) => {
  try {
    if (req.query.settingId && !validId(req.query.settingId)) {
      return res.status(400).json(INVALID_ID);
    }
    const picked = pickSettingUpdate(req.body);
    if (!picked.ok) {
      return res.status(400).json({ status: false, message: picked.message });
    }
    const setting = req.query.settingId
      ? await Setting.findById(req.query.settingId)
      : await Setting.findOne();
    if (!setting) return res.json({ status: false, message: 'Setting not found' });
    Object.assign(setting, picked.update);
    await setting.save();
    res.json({ status: true, message: 'Setting updated successfully', data: forAdmin(setting) });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 通用开关（兼容原版：?settingId=&type=；或 body {type} / {field,value}）
// L15：仅允许已知布尔开关；{field,value} 形式必须命中同一白名单。
router.put('/handleSwitch', async (req, res) => {
  try {
    const settingId = req.query.settingId || req.body?.settingId;
    if (settingId && !validId(settingId)) {
      return res.status(400).json(INVALID_ID);
    }
    const setting = settingId ? await Setting.findById(settingId) : await Setting.findOne();
    if (!setting) return res.json({ status: false, message: 'Setting not found' });

    const field = req.query.type || req.body?.type || req.body?.field;
    if (!field || !SETTING_BOOLEAN_SWITCHES.has(field)) {
      return res.status(400).json({ status: false, message: 'Unsupported switch field !' });
    }
    // 支持嵌套开关 featureFlags.<key>：只切换单一叶子，保留其余可选能力状态。
    const dotIndex = String(field).indexOf('.');
    const target = dotIndex > -1 ? setting[String(field).slice(0, dotIndex)] : setting;
    const key = dotIndex > -1 ? String(field).slice(dotIndex + 1) : String(field);
    if (!target || typeof target !== 'object') {
      return res.status(400).json({ status: false, message: 'Unsupported switch field !' });
    }
    if (req.body?.value !== undefined) {
      if (typeof req.body.value !== 'boolean') {
        return res.status(400).json({ status: false, message: 'Switch value must be boolean !' });
      }
      target[key] = req.body.value;
    } else {
      target[key] = !target[key];
    }
    await setting.save();
    res.json({ status: true, message: 'Setting updated successfully', data: forAdmin(setting) });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 存储开关（兼容原版：?settingId=&type=，切换 setting.storage[type]）
router.put('/handleStorageSwitch', async (req, res) => {
  try {
    const settingId = req.query.settingId || req.body?.settingId;
    if (settingId && !validId(settingId)) {
      return res.status(400).json(INVALID_ID);
    }
    const setting = settingId ? await Setting.findById(settingId) : await Setting.findOne();
    if (!setting) return res.json({ status: false, message: 'Setting not found' });

    const type = req.query.type || req.body?.type;
    if (type) {
      if (!STORAGE_TYPES.has(type)) {
        return res.status(400).json({ status: false, message: 'Unsupported storage type !' });
      }
      setting.storage = { local: false, awsS3: false, digitalOcean: false };
      setting.storage[type] = true;
    } else {
      const { awsS3, digitalOcean, local } = req.body || {};
      for (const [key, value] of Object.entries({ awsS3, digitalOcean, local })) {
        if (typeof value !== 'boolean') {
          return res.status(400).json({ status: false, message: `storage.${key} 必须为布尔值` });
        }
      }
      if (Number(awsS3) + Number(digitalOcean) + Number(local) !== 1) {
        return res.status(400).json({ status: false, message: '存储方式必须三选一' });
      }
      setting.storage = { awsS3, digitalOcean, local };
    }
    await setting.save();
    res.json({ status: true, message: 'Storage updated successfully', data: forAdmin(setting) });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
