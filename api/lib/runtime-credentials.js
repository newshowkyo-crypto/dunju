'use strict';

/**
 * G1 运行时凭证投影（active Credential → 真实运行时读取）。
 *
 * 状态链：save draft → test → enable → load/reload → runtime env projection →
 *          业务模块读取 → audit。
 *
 * 安全边界：
 * - 只读取 status='active' 的最新版本；draft/disabled 一律不生效；
 * - 用 CREDENTIAL_MASTER_KEY 在进程内解密，明文不落库、不写日志、不进响应；
 * - 仅把映射表内的环境键投影到 process.env，且停用/轮换会立即删除旧键；
 * - 解密失败、版本冲突或配置缺失时失败关闭（跳过该字段并记录错误计数）。
 */

const Credential = require('../models/Credential');
const vault = require('./credential-vault');

// credential provider.key → 运行时环境键（多键用于同一语义的不同消费者）。
const RUNTIME_KEY_MAP = {
  'site.siteDomain': ['FRONTEND_URL'],
  'site.apiUrl': ['API_PUBLIC_URL'],
  'site.adminUrl': ['ADMIN_URL'],
  'site.corsOrigins': ['CORS_ALLOW_ORIGINS'],
  'site.proxyTrustedHosts': ['TRUSTED_PROXY_HOSTS'],
  'site.defaultRegion': ['DEFAULT_REGION'],
  'site.defaultLanguage': ['DEFAULT_LANGUAGE'],
  'smtp.smtpHost': ['SMTP_HOST'],
  'smtp.smtpPort': ['SMTP_PORT'],
  'smtp.smtpUser': ['SMTP_USER'],
  'smtp.smtpPassword': ['SMTP_PASSWORD'],
  'smtp.smtpFrom': ['MAIL_FROM'],
  'smtp.resendApiKey': ['RESEND_API_KEY'],

  'payment.stripeSecretKey': ['STRIPE_SECRET_KEY'],
  'payment.stripePublishableKey': ['NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY', 'STRIPE_PUBLISHABLE_KEY'],
  'payment.stripeWebhookSecret': ['STRIPE_WEBHOOK_SECRET'],
  'payment.razorpayKeyId': ['RAZORPAY_KEY_ID'],
  'payment.razorpaySecretKey': ['RAZORPAY_SECRET_KEY'],
  'payment.flutterwavePublicKey': ['FLUTTERWAVE_PUBLIC_KEY'],
  'payment.flutterwaveSecretKey': ['FLUTTERWAVE_SECRET_KEY'],

  'storage.storageDriver': ['OBJECT_STORAGE_DRIVER'],
  'storage.s3Bucket': ['OBJECT_STORAGE_BUCKET'],
  'storage.s3Region': ['OBJECT_STORAGE_REGION'],
  'storage.s3Endpoint': ['OBJECT_STORAGE_ENDPOINT'],
  'storage.s3AccessKey': ['OBJECT_STORAGE_ACCESS_KEY'],
  'storage.s3SecretKey': ['OBJECT_STORAGE_SECRET_KEY'],
  'storage.r2AccountId': ['OBJECT_STORAGE_R2_ACCOUNT_ID'],
  'storage.doSpaceName': ['OBJECT_STORAGE_SPACES_NAME'],
  'storage.cdnBase': ['CDN_BASE_URL'],
  // G4：批准驱动——值为 'true' 才允许对象存储适配器进入 configured。
  'storage.s3Approved': ['OBJECT_STORAGE_S3_APPROVED'],
  'storage.spacesApproved': ['OBJECT_STORAGE_SPACES_APPROVED'],

  'transcode.ffmpegPath': ['FFMPEG_BIN'],
  'transcode.ffprobePath': ['FFPROBE_BIN'],
  'transcode.transcodeWorkerUrl': ['TRANSCODE_WORKER_URL'],
  'transcode.transcodeSharedVolume': ['TRANSCODE_SHARED_VOLUME'],

  'ads.admobAppId': ['ADMOB_APP_ID'],
  'ads.adUnitIds': ['AD_UNIT_IDS_JSON'],
  'ads.attributionWebhook': ['ATTRIBUTION_WEBHOOK_URL'],
  'ads.utmDefaults': ['UTM_DEFAULTS_JSON'],

  'social.googleClientId': ['GOOGLE_CLIENT_ID'],
  'social.googleClientSecret': ['GOOGLE_CLIENT_SECRET'],
  'social.appleClientId': ['APPLE_CLIENT_ID'],
  'social.applePrivateKey': ['APPLE_PRIVATE_KEY'],

  'notify.fcmServerKey': ['FCM_SERVER_KEY'],
  'notify.onesignalKey': ['ONESIGNAL_KEY'],
  'notify.telegramBotToken': ['TELEGRAM_BOT_TOKEN'],
  'notify.whatsappPhoneNumber': ['WHATSAPP_PHONE_NUMBER'],

  'ops.healthCheckUrl': ['HEALTH_CHECK_URL'],
  'ops.alertWebhook': ['ALERT_WEBHOOK_URL'],
  'ops.logDrain': ['LOG_DRAIN_URL'],
  'ops.backupBucket': ['BACKUP_BUCKET'],
  'ops.monitoringToken': ['MONITORING_TOKEN'],
  'ops.opsToken': ['OPS_TOKEN'],

  'vps.vpsAddress': ['VPS_ADDRESS'],
  'vps.sshHost': ['VPS_SSH_HOST'],
  'vps.sshPort': ['VPS_SSH_PORT'],
  'vps.sshUser': ['VPS_SSH_USER'],
  'vps.registry': ['VPS_REGISTRY'],
  'vps.composeProject': ['VPS_COMPOSE_PROJECT'],
  'vps.reverseProxyHost': ['VPS_REVERSE_PROXY_HOST'],
};

const state = {
  values: new Map(),
  appliedKeys: new Set(),
  loadedAt: null,
  generation: 0,
  activeCount: 0,
  errors: [],
};

function masterKey() {
  return String(process.env.CREDENTIAL_MASTER_KEY || '').trim();
}

/** 供测试与启动审计使用：只暴露元数据，绝不返回明文或密文。 */
function runtimeProjectionSummary() {
  return {
    loadedAt: state.loadedAt,
    generation: state.generation,
    activeCount: state.activeCount,
    projectedKeys: [...state.appliedKeys].sort(),
    projectedCredentials: [...state.values.keys()].sort(),
    errors: state.errors.map((item) => ({ provider: item.provider, key: item.key, message: item.message })),
  };
}

function clearRuntimeCredentials() {
  for (const key of state.appliedKeys) {
    delete process.env[key];
  }
  state.values = new Map();
  state.appliedKeys = new Set();
  state.loadedAt = null;
  state.generation += 1;
  state.activeCount = 0;
  state.errors = [];
}

/**
 * 从数据库读取全部 active 凭证，解密后建立进程内投影。
 * @returns {Promise<{activeCount:number, projectedKeys:string[], errors:Array}>}
 */
async function loadRuntimeCredentials({ applyEnv = true } = {}) {
  const nextValues = new Map();
  const nextApplied = new Set();
  const errors = [];

  let records = [];
  try {
    records = await Credential.find({ status: 'active' }).select('+value').lean().exec();
  } catch (err) {
    errors.push({ provider: '*', key: '*', message: `凭证库读取失败：${err.code || err.name || 'unknown'}` });
    state.errors = errors;
    throw err;
  }

  const key = masterKey();
  for (const record of records) {
    const id = `${record.provider}.${record.key}`;
    let plain = null;
    try {
      if (!record.value) throw new Error('空密文包');
      plain = vault.decrypt(record.value, `${record.provider}:${record.key}`, key);
    } catch (err) {
      errors.push({
        provider: record.provider,
        key: record.key,
        message: `解密失败：${err.code || err.name || 'decrypt-error'}（失败关闭，未投影）`,
      });
      continue;
    }
    nextValues.set(id, { provider: record.provider, key: record.key, version: record.version, value: plain });
    const targets = RUNTIME_KEY_MAP[id] || [];
    for (const envKey of targets) nextApplied.add(envKey);
  }

  // 原子替换：先计算差集再一次性改写环境投影，避免半新半旧。
  if (applyEnv) {
    for (const envKey of state.appliedKeys) {
      if (!nextApplied.has(envKey)) delete process.env[envKey];
    }
    for (const [id, entry] of nextValues) {
      const targets = RUNTIME_KEY_MAP[id] || [];
      for (const envKey of targets) process.env[envKey] = entry.value;
    }
  }

  state.values = nextValues;
  state.appliedKeys = nextApplied;
  state.loadedAt = new Date().toISOString();
  state.generation += 1;
  state.activeCount = nextValues.size;
  state.errors = errors;

  return {
    activeCount: nextValues.size,
    projectedKeys: [...nextApplied].sort(),
    errors: errors.map((item) => ({ provider: item.provider, key: item.key, message: item.message })),
  };
}

/** 兼容命名：后台变更后立即热加载。 */
function reloadRuntimeCredentials(options = {}) {
  return loadRuntimeCredentials(options);
}

/** 同步读取投影值；未投影时回退环境变量（部署直注场景），再缺省返回空串。 */
function runtimeValue(provider, credentialKey, envFallback = '') {
  const entry = state.values.get(`${provider}.${credentialKey}`);
  if (entry) return entry.value;
  const fallback = process.env[String(envFallback)];
  return fallback === undefined || fallback === null ? '' : String(fallback);
}

/** 是否已有 active 投影（用于判定“后台已启用”而非仅环境注入）。 */
function hasActiveCredential(provider, credentialKey) {
  return state.values.has(`${provider}.${credentialKey}`);
}

module.exports = {
  RUNTIME_KEY_MAP,
  runtimeProjectionSummary,
  clearRuntimeCredentials,
  loadRuntimeCredentials,
  reloadRuntimeCredentials,
  runtimeValue,
  hasActiveCredential,
};
