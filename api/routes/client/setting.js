const express = require('express');
const Setting = require('../../models/Setting');
const { clientAuth } = require('../../middlewares/auth');
const { toPublicSetting } = require('../../lib/public-settings');
const { describePaymentOptions } = require('../../lib/checkout-policy');
// L30：渠道状态目录（可用/待联调/关闭 + 后端模式 + 市场 + 证据）
const { describePaymentProviders, describeWebCheckout } = require('../../lib/payment-providers');
const { describeAdOptions } = require('../../lib/ad-policy');
// G4/G8：公开下发的可选能力只保留严格布尔开关，未知/非法值一律按关闭处理
const { normalizeFeatureFlags } = require('../../lib/feature-flags');

const router = express.Router();

// 对齐原版 setting/retrieveSettingsForUser。
// L10：响应按公开允许列表投影，私密字段（支付私钥、邮件/存储/翻译密钥等）不下发。
// L16：附加真实可售状态 payments（仅布尔，不含任何密钥），供结算页展示。
// L19：附加广告开关状态 ads（仅布尔），供奖励中心/播放页同步前台状态。
// 返回：{ status, message, setting }
router.get('/retrieveSettingsForUser', clientAuth, async (req, res) => {
  try {
    // 空站也应能浏览。不要在访客 GET 中建站或套用默认开启收款的模型。
    const saved = await Setting.findOne();
    const setting = saved || Setting.initialSwitches;
    const publicSetting = toPublicSetting(setting, saved ? process.env : {});
    publicSetting.payments = {
      ...describePaymentOptions(setting),
      providers: describePaymentProviders(setting),
    };
    const stripe = publicSetting.payments.stripe;
    stripe.webEnabled = describeWebCheckout(setting, stripe.enabled).enabled;
    publicSetting.ads = describeAdOptions(setting);
    publicSetting.featureFlags = normalizeFeatureFlags(setting);
    res.json({ status: true, message: 'Setting fetch Successfully', setting: publicSetting });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
