'use strict';

/**
 * P1 后台凭证中心目录（产品化收口阶段二）。
 *
 * 只描述“可填写什么、如何测试、是否敏感”，不保存任何真实值。
 * 真实值一律经 credential-vault 加密后落库，接口只返回尾部掩码。
 */

const GROUPS = [
  {
    id: 'site',
    label: '站点与 SEO',
    fields: [
      { key: 'siteDomain', label: '站点域名', secret: false, tester: 'format', pattern: /^https:\/\/[^\s]+$/ },
      { key: 'apiUrl', label: 'API 地址', secret: false, tester: 'format', pattern: /^https:\/\/[^\s]+$/ },
      { key: 'adminUrl', label: '后台地址', secret: false, tester: 'format', pattern: /^https:\/\/[^\s]+$/ },
      { key: 'corsOrigins', label: 'CORS 来源（逗号分隔）', secret: false, tester: 'none' },
      { key: 'proxyTrustedHosts', label: '代理信任主机', secret: false, tester: 'none' },
      { key: 'defaultRegion', label: '默认地区', secret: false, tester: 'none' },
      { key: 'defaultLanguage', label: '默认语言', secret: false, tester: 'none' },
    ],
  },
  {
    id: 'smtp',
    label: '邮件（SMTP / Resend）',
    fields: [
      { key: 'smtpHost', label: 'SMTP 主机', secret: false, tester: 'tcp', portKey: 'smtpPort' },
      { key: 'smtpPort', label: 'SMTP 端口', secret: false, tester: 'none' },
      { key: 'smtpUser', label: 'SMTP 用户', secret: false, tester: 'none' },
      { key: 'smtpPassword', label: 'SMTP 密码', secret: true, tester: 'tcp', hostKey: 'smtpHost', portKey: 'smtpPort' },
      { key: 'smtpFrom', label: '发件地址', secret: false, tester: 'format', pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/ },
      { key: 'resendApiKey', label: 'Resend API Key', secret: true, tester: 'resend' },
    ],
  },
  {
    id: 'payment',
    label: '支付渠道',
    fields: [
      { key: 'stripeSecretKey', label: 'Stripe Secret Key', secret: true, tester: 'stripe' },
      { key: 'stripePublishableKey', label: 'Stripe Publishable Key', secret: false, tester: 'none' },
      { key: 'stripeWebhookSecret', label: 'Stripe Webhook Signing Secret', secret: true, tester: 'none' },
      { key: 'razorpayKeyId', label: 'Razorpay Key ID', secret: false, tester: 'none' },
      { key: 'razorpaySecretKey', label: 'Razorpay Secret Key', secret: true, tester: 'none' },
      { key: 'flutterwavePublicKey', label: 'Flutterwave Public Key', secret: false, tester: 'none' },
      { key: 'flutterwaveSecretKey', label: 'Flutterwave Secret Key', secret: true, tester: 'none' },
    ],
  },
  {
    id: 'storage',
    label: '对象存储与 CDN',
    fields: [
      { key: 'storageDriver', label: '存储驱动', secret: false, tester: 'none' },
      { key: 's3Bucket', label: 'S3 Bucket', secret: false, tester: 'none' },
      { key: 's3Region', label: 'S3 Region', secret: false, tester: 'none' },
      { key: 's3Endpoint', label: 'S3 Endpoint', secret: false, tester: 'http', allowValueAsUrl: true },
      { key: 's3AccessKey', label: 'S3 Access Key', secret: false, tester: 'none' },
      { key: 's3SecretKey', label: 'S3 Secret Key', secret: true, tester: 'none' },
      { key: 'r2AccountId', label: 'Cloudflare R2 Account ID', secret: false, tester: 'none' },
      { key: 'doSpaceName', label: 'DigitalOcean Space', secret: false, tester: 'none' },
      { key: 'cdnBase', label: 'CDN 基址', secret: false, tester: 'http', allowValueAsUrl: true },
      // G4：批准驱动——未填写“true”时即使凭据齐全也保持失败关闭。
      { key: 's3Approved', label: '批准启用 S3/R2（true）', secret: false, tester: 'none' },
      { key: 'spacesApproved', label: '批准启用 DigitalOcean Spaces（true）', secret: false, tester: 'none' },
    ],
  },
  {
    id: 'transcode',
    label: 'FFmpeg 与转码 Worker',
    fields: [
      { key: 'ffmpegPath', label: 'FFmpeg 路径', secret: false, tester: 'format', pattern: /\S+/ },
      { key: 'ffprobePath', label: 'FFprobe 路径', secret: false, tester: 'format', pattern: /\S+/ },
      { key: 'transcodeWorkerUrl', label: 'Worker 地址', secret: false, tester: 'http', allowValueAsUrl: true },
      { key: 'transcodeSharedVolume', label: '共享卷', secret: false, tester: 'none' },
    ],
  },
  {
    id: 'ads',
    label: '广告、归因与 UTM',
    fields: [
      { key: 'admobAppId', label: 'AdMob App ID', secret: false, tester: 'none' },
      { key: 'adUnitIds', label: '广告位 ID（JSON）', secret: false, tester: 'format', pattern: /\S+/ },
      // 出站 webhook 不做 GET 探测（会误触达或返回 405），启用门由审批字段/人工确认。
      { key: 'attributionWebhook', label: '归因回传 Webhook', secret: true, tester: 'none' },
      { key: 'utmDefaults', label: '默认 UTM（JSON）', secret: false, tester: 'none' },
    ],
  },
  {
    id: 'social',
    label: '社交登录',
    fields: [
      { key: 'googleClientId', label: 'Google Client ID', secret: false, tester: 'none' },
      { key: 'googleClientSecret', label: 'Google Client Secret', secret: true, tester: 'none' },
      { key: 'appleClientId', label: 'Apple Client ID', secret: false, tester: 'none' },
      { key: 'applePrivateKey', label: 'Apple Private Key', secret: true, tester: 'none' },
    ],
  },
  {
    id: 'notify',
    label: '通知与客服',
    fields: [
      { key: 'fcmServerKey', label: 'FCM Server Key', secret: true, tester: 'none' },
      { key: 'onesignalKey', label: 'OneSignal Key', secret: true, tester: 'none' },
      { key: 'telegramBotToken', label: 'Telegram Bot Token', secret: true, tester: 'telegram' },
      { key: 'whatsappPhoneNumber', label: 'WhatsApp 号码', secret: false, tester: 'none' },
    ],
  },
  {
    id: 'ops',
    label: '监控、告警、日志与备份',
    fields: [
      { key: 'healthCheckUrl', label: '健康检查地址', secret: false, tester: 'http', allowValueAsUrl: true },
      { key: 'opsToken', label: 'OPS 令牌', secret: true, tester: 'format', pattern: /^\S{8,}$/ },
      { key: 'alertWebhook', label: '告警 Webhook', secret: true, tester: 'none' },
      { key: 'logDrain', label: '日志收集端', secret: false, tester: 'none' },
      { key: 'backupBucket', label: '备份 Bucket', secret: false, tester: 'none' },
      { key: 'monitoringToken', label: '监控令牌', secret: true, tester: 'none' },
    ],
  },
  {
    id: 'vps',
    label: 'VPS、镜像仓库与反向代理',
    fields: [
      { key: 'vpsAddress', label: 'VPS 地址', secret: false, tester: 'http', allowValueAsUrl: true },
      { key: 'sshHost', label: 'SSH 主机', secret: false, tester: 'tcp', portKey: 'sshPort' },
      { key: 'sshPort', label: 'SSH 端口', secret: false, tester: 'none' },
      { key: 'sshUser', label: 'SSH 用户', secret: false, tester: 'none' },
      { key: 'registry', label: '镜像仓库', secret: false, tester: 'none' },
      { key: 'composeProject', label: 'Compose 项目名', secret: false, tester: 'none' },
      { key: 'reverseProxyHost', label: '反向代理主机', secret: false, tester: 'none' },
    ],
  },
];

const GROUP_INDEX = new Map(GROUPS.map((group) => [group.id, group]));
const FIELD_INDEX = new Map();
for (const group of GROUPS) {
  for (const field of group.fields) FIELD_INDEX.set(`${group.id}.${field.key}`, { ...field, group: group.id });
}

module.exports = { GROUPS, GROUP_INDEX, FIELD_INDEX };
