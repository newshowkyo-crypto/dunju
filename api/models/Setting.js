const mongoose = require('mongoose');

const settingSchema = new mongoose.Schema(
  {
    currency: {
      name: { type: String, default: 'USD' },
      symbol: { type: String, default: '$' },
      countryCode: { type: String, default: 'USA' },
      currencyCode: { type: String, default: 'USD' },
      isDefault: { type: Boolean, default: true },
    },
    storage: {
      awsS3: { type: Boolean, default: false },
      digitalOcean: { type: Boolean, default: false },
      local: { type: Boolean, default: true },
    },
    android: {
      google: {
        interstitial: { type: String, default: '' },
        native: { type: String, default: '' },
        reward: { type: String, default: '' },
      },
    },
    ios: {
      google: {
        interstitial: { type: String, default: '' },
        native: { type: String, default: '' },
        reward: { type: String, default: '' },
      },
    },
    googlePlaySwitch: { type: Boolean, default: true },
    stripeSwitch: { type: Boolean, default: true },
    stripePublishableKey: { type: String, default: '' },
    stripeSecretKey: { type: String, default: '' },
    razorPaySwitch: { type: Boolean, default: false },
    razorPayId: { type: String, default: '' },
    razorSecretKey: { type: String, default: '' },
    flutterWaveId: { type: String, default: '' },
    flutterWaveSwitch: { type: Boolean, default: false },
    privacyPolicyLink: { type: String, default: '' },
    termsOfUsePolicyLink: { type: String, default: '' },
    durationOfShorts: { type: Number, default: 720 },
    minCoinForCashOut: { type: Number, default: 0 },
    minWithdrawalRequestedCoin: { type: Number, default: 0 },
    referralRewardCoins: { type: Number, default: 40 },
    watchingVideoRewardCoins: { type: Number, default: 100 },
    commentingRewardCoins: { type: Number, default: 100 },
    likeVideoRewardCoins: { type: Number, default: 100 },
    loginRewardCoins: { type: Number, default: 5000 },
    maxAdPerDay: { type: Number, default: 6 },
    isGoogle: { type: Boolean, default: false },
    // L18：奖励发放开关与每日边界时区（服务端唯一口径，外部请求无权决定）
    loginRewardSwitch: { type: Boolean, default: true },
    referralRewardSwitch: { type: Boolean, default: true },
    dailyRewardTimezone: { type: String, default: 'UTC' },
    // L19：看广告发奖/解锁默认关闭——没有可信平台证明时不产生任何广告收益写操作
    adRewardSwitch: { type: Boolean, default: false },
    adUnlockSwitch: { type: Boolean, default: false },
    privateKey: { type: mongoose.Schema.Types.Mixed, default: {} },
    freeEpisodesForNonVip: { type: Number, default: 2 },
    appStoreUrl: { type: String, default: '' },
    googlePlayUrl: { type: String, default: '' },
    contactEmail: { type: String, default: '' },
    // L41：条款页「最后更新」日期（如 2026-12-01）；空则前端不渲染，避免不可追溯的硬编码日期
    termsUpdatedAt: { type: String, default: '' },
    // L41：政策版本号（随静态法务页响应头 Policy-Version 与 C 端设置下发）
    policyVersion: { type: String, default: '' },
    resendApiKey: { type: String, default: '' },
    awsAccessKey: { type: String, default: '' },
    awsBucketName: { type: String, default: '' },
    awsEndpoint: { type: String, default: '' },
    awsHostname: { type: String, default: '' },
    awsRegion: { type: String, default: '' },
    awsSecretKey: { type: String, default: '' },
    doAccessKey: { type: String, default: '' },
    doBucketName: { type: String, default: '' },
    doEndpoint: { type: String, default: '' },
    doHostname: { type: String, default: '' },
    doRegion: { type: String, default: '' },
    doSecretKey: { type: String, default: '' },
    baiduApiKey: { type: String, default: '' },
    baiduSecretKey: { type: String, default: '' },
    baiduSubtitleSwitch: { type: Boolean, default: true },
    baiduTranslateAppId: { type: String, default: '' },
    baiduTranslateSecret: { type: String, default: '' },
    subtitleFfmpegPath: { type: String, default: 'ffmpeg' },
    subtitleTargetLanguages: { type: [String], default: ['en', 'zh', 'zht'] },
    aliyunTranslateAccessKeyId: { type: String, default: '' },
    aliyunTranslateAccessKeySecret: { type: String, default: '' },
    subtitleSwitch: { type: Boolean, default: true },
    // 线上原版实测（2026-11-13）：站头品牌由设置驱动，前端把整份品牌写入
    // localStorage 的 siteBrand 键；siteName/siteLogo 为空时站头只渲染红色站名
    siteName: { type: String, default: '' },
    siteLogo: { type: String, default: '' },
    // 线上原版实测（2026-11-14）：移动端页脚（原版 J 组件）不读 env 常量，
    // 而是读设置里的这三组联系胶囊与两行文案；href 为空的胶囊会被 filter 掉
    tgChannelUrl: { type: String, default: '' },
    tgChannelTitle: { type: String, default: '' },
    tgChannelSubtitle: { type: String, default: '' },
    tgSupportUrl: { type: String, default: '' },
    tgSupportTitle: { type: String, default: '' },
    tgSupportSubtitle: { type: String, default: '' },
    waSupportUrl: { type: String, default: '' },
    waSupportTitle: { type: String, default: '' },
    waSupportSubtitle: { type: String, default: '' },
    footerDisclaimer: { type: String, default: '' },
    footerCopyright: { type: String, default: '' },
    enabledLocales: { type: [String], default: [] },
    // G4/G8 可选能力开关：默认全部安全关闭，后台可视化显示“未启用/待批准”。
    featureFlags: {
      subscriptions: { type: Boolean, default: false },
      additionalProviders: { type: Boolean, default: false },
      dubbing: { type: Boolean, default: false },
      socialLogin: { type: Boolean, default: false },
      rewardedAds: { type: Boolean, default: false },
      nativeApps: { type: Boolean, default: false },
      additionalMarkets: { type: Boolean, default: false },
    },
  },
  { timestamps: true }
);

// 仅用于新站引导。不要改动已有站点或历史记录读取时的默认值。
settingSchema.statics.initialSwitches = Object.freeze({
  stripeSwitch: false, googlePlaySwitch: false, loginRewardSwitch: false,
  referralRewardSwitch: false, adRewardSwitch: false, adUnlockSwitch: false,
});

module.exports = mongoose.model('Setting', settingSchema);
