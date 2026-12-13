'use strict';

// L42 邮件通道：未配置真实通道时使用隔离测试适配器（落库 EmailOutbox），
// 且任何调用方都必须按 delivered=false 如实呈现，不得向前台暗示已投递。
//
// G2 真实传输：Resend HTTPS / SMTP 协议适配器。状态机：
//   pending → (成功) delivered | (可重试失败) retrying | (耗尽) failed | (永久错误) permanent
// 幂等：idempotencyKey = sha256(purpose|toHash|link)，同键不重复投递；
// 脱敏：非隔离环境正文链接 redact、to 只存 HMAC/掩码，恢复重试用加密信封。
//
// L93：明文链接只允许在批准的非生产、非公开部署隔离条件保存。判定同时检查
// NODE_ENV 与仓库部署身份 APP_DEPLOYMENT；生产/公开预发布（public、public-staging、
// staging）失败关闭为脱敏模式，仅本地测试或显式批准的开发隔离可保留明文。

const crypto = require('node:crypto');
const EmailOutbox = require('../models/EmailOutbox');
const { hashIdentifier, maskEmail } = require('./privacy');
// L94：链接在写入 outbox 前必须与已配置站点源一致，防止误发往其它域。
const { assertLinkAudience } = require('./site-urls');
const { logger } = require('./logger');
const vault = require('./credential-vault');
const { sendViaResend, sendViaSmtp, MailTransportError } = require('./mail-transports');

const PUBLIC_DEPLOYMENTS = new Set(['public', 'public-staging', 'staging']);
const DEFAULT_MAX_ATTEMPTS = 5;
const BACKOFF_BASE_MS = 30_000;
const BACKOFF_CAP_MS = 60 * 60 * 1000;

function isPublicDeployment(env = process.env) {
  return PUBLIC_DEPLOYMENTS.has(String(env.APP_DEPLOYMENT || '').trim().toLowerCase());
}

/**
 * 是否启用明文链接测试适配器。规则（按顺序）：
 * - 显式 MAIL_INBOX_ISOLATION=0 一律关闭；
 * - 生产 NODE_ENV=production 一律关闭；
 * - 公开部署身份（APP_DEPLOYMENT=public/public-staging/staging）一律关闭，
 *   防止预发布错配 NODE_ENV=test 或误设开关导致明文凭证落库；
 * - 其余环境在显式 MAIL_INBOX_ISOLATION=1 或 NODE_ENV=test 时启用（本地隔离 harness）。
 */
function isInboxIsolationEnabled(env = process.env) {
  const flag = String(env.MAIL_INBOX_ISOLATION || '').trim().toLowerCase();
  if (flag === '0') return false;
  const nodeEnv = String(env.NODE_ENV || '').trim().toLowerCase();
  if (nodeEnv === 'production') return false;
  if (isPublicDeployment(env)) return false;
  if (flag === '1') return true;
  return nodeEnv === 'test';
}

/** SMTP_URL 兼容解析（旧部署注入方式）；生产推荐改用凭证中心字段。 */
function parseSmtpUrl(raw) {
  const value = String(raw || '').trim();
  if (!/^smtps?:\/\//i.test(value)) return null;
  try {
    const url = new URL(value);
    return {
      host: url.hostname,
      port: Number(url.port) || (value.startsWith('smtps://') ? 465 : 587),
      user: decodeURIComponent(url.username || ''),
      password: decodeURIComponent(url.password || ''),
    };
  } catch {
    return null;
  }
}

/**
 * 解析生效的真实通道：优先 Resend，其次 SMTP 完整配置。
 * @returns {{configured:boolean, channel:'resend'|'smtp'|'', reason:string, config:object|null}}
 */
function resolveMailChannel(env = process.env) {
  const resendApiKey = String(env.RESEND_API_KEY || '').trim();
  if (resendApiKey) {
    if (!/^re_[A-Za-z0-9_-]{8,}$/.test(resendApiKey)) {
      return { configured: false, channel: '', reason: 'resend-api-key-invalid', config: null };
    }
    const from = String(env.MAIL_FROM || '').trim();
    if (!from) return { configured: false, channel: '', reason: 'mail-from-missing', config: null };
    return { configured: true, channel: 'resend', reason: '', config: { apiKey: resendApiKey, from } };
  }

  let smtp = {
    host: String(env.SMTP_HOST || '').trim(),
    port: Number(env.SMTP_PORT || 0),
    user: String(env.SMTP_USER || '').trim(),
    password: String(env.SMTP_PASSWORD || '').trim(),
  };
  const from = String(env.MAIL_FROM || '').trim();
  if ((!smtp.host || !smtp.port || !smtp.user || !smtp.password) && env.SMTP_URL) {
    const parsed = parseSmtpUrl(env.SMTP_URL);
    if (parsed) smtp = parsed;
  }
  if (!smtp.host || !Number.isInteger(smtp.port) || smtp.port <= 0 || !smtp.user || !smtp.password || !from) {
    return { configured: false, channel: '', reason: 'no-real-channel-configured', config: null };
  }
  return {
    configured: true,
    channel: 'smtp',
    reason: '',
    config: { ...smtp, from },
  };
}

function realChannelConfigured() {
  return resolveMailChannel().configured;
}

function redactMailError(message) {
  return String(message || '')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[EMAIL]')
    .replace(/\b(re|sk|whsec)_[A-Za-z0-9_-]{6,}/g, '[KEY]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [REDACTED]')
    .slice(0, 300);
}

function backoffMs(attempt) {
  const exponent = Math.max(0, Math.min(8, Number(attempt) || 0));
  return Math.min(BACKOFF_BASE_MS * 2 ** exponent, BACKOFF_CAP_MS);
}

function recipientOf(record) {
  if (record.to) return record.to;
  if (record.toEnvelope && record.toEnvelope.v) {
    return vault.decrypt(record.toEnvelope, 'mail-outbox:recipient', String(process.env.CREDENTIAL_MASTER_KEY || ''));
  }
  return '';
}

async function persistOutbox({ recipient, subject, text, purpose, channel, reason, audience }) {
  try {
    await EmailOutbox.create({
      ...recipient,
      subject,
      text,
      purpose,
      audience: audience || 'client',
      channel,
      status: 'pending',
      delivered: false,
      reason,
    });
    return { delivered: false, channel, reason };
  } catch (err) {
    // 只记录受控诊断字段：阶段与错误码，不回显供应商原始错误、邮箱、链接或凭证。
    logger.warn('email_outbox.persist_failed', '邮件 outbox 落库失败', {
      stage: 'persist',
      purpose: purpose || '',
      reason: err && err.code ? String(err.code) : err && err.name ? String(err.name) : 'unknown',
    });
    return { delivered: false, channel, reason: 'outbox-persist-failed' };
  }
}

function outcomeSummary(record, extra = {}) {
  return {
    delivered: Boolean(record.delivered),
    channel: record.channel,
    status: record.status,
    attempts: Number(record.attempts || 0),
    providerMessageId: record.providerMessageId || '',
    reason: record.reason || '',
    ...extra,
  };
}

/**
 * 对一条 outbox 记录执行真实投递并更新状态机。返回更新后的记录摘要。
 * 失败分类：可重试且未耗尽 → retrying + nextAttemptAt；耗尽 → failed；永久错误 → permanent。
 */
async function deliverOutboxRecord(record, { env = process.env, maxAttempts = DEFAULT_MAX_ATTEMPTS } = {}) {
  const channelConfig = resolveMailChannel(env);
  if (!channelConfig.configured) {
    await EmailOutbox.updateOne(
      { _id: record._id },
      { $set: { status: 'failed', lastError: `通道不可用：${channelConfig.reason}`, delivered: false, reason: 'channel-unavailable' } }
    );
    record.status = 'failed';
    record.reason = 'channel-unavailable';
    return outcomeSummary(record);
  }

  let to = '';
  try {
    to = recipientOf(record);
  } catch (err) {
    // 恢复信封无法解密（主密钥缺失/密文损坏）时必须落账失败，不得让异常冒泡拖垮 worker。
    const lastError = redactMailError(`${err.code || err.name || 'MAIL_ERROR'}: ${err.message}`);
    await EmailOutbox.updateOne(
      { _id: record._id },
      { $set: { status: 'failed', lastError, delivered: false, reason: 'recipient-unavailable' } }
    );
    record.status = 'failed';
    record.reason = 'recipient-unavailable';
    logger.warn('email_outbox.recipient_unavailable', '邮件恢复信封不可用', { stage: 'recover', purpose: record.purpose });
    return outcomeSummary(record);
  }
  if (!to) {
    await EmailOutbox.updateOne(
      { _id: record._id },
      { $set: { status: 'failed', lastError: '收件地址不可用', delivered: false, reason: 'recipient-unavailable' } }
    );
    record.status = 'failed';
    record.reason = 'recipient-unavailable';
    return outcomeSummary(record);
  }

  const attempts = Number(record.attempts || 0) + 1;
  try {
    const result = channelConfig.channel === 'resend'
      ? await sendViaResend({
        apiKey: channelConfig.config.apiKey,
        from: channelConfig.config.from,
        to,
        subject: record.subject,
        text: record.text,
        idempotencyKey: record.idempotencyKey || undefined,
      })
      : await sendViaSmtp({
        ...channelConfig.config,
        to,
        subject: record.subject,
        text: record.text,
      });

    await EmailOutbox.updateOne(
      { _id: record._id },
      {
        $set: {
          status: 'delivered',
          delivered: true,
          deliveredAt: new Date(),
          attempts,
          nextAttemptAt: null,
          providerMessageId: result.providerMessageId || '',
          lastError: '',
          reason: 'delivered',
        },
      }
    );
    Object.assign(record, { status: 'delivered', delivered: true, attempts, providerMessageId: result.providerMessageId, reason: 'delivered' });
    logger.info('email_outbox.delivered', '邮件投递成功', { channel: channelConfig.channel, purpose: record.purpose, attempts });
    return outcomeSummary(record);
  } catch (err) {
    const retryable = Boolean(err instanceof MailTransportError && err.retryable);
    const exhausted = !retryable || attempts >= Math.max(1, Number(maxAttempts) || DEFAULT_MAX_ATTEMPTS);
    const status = retryable ? (exhausted ? 'failed' : 'retrying') : 'permanent';
    const nextAttemptAt = status === 'retrying' ? new Date(Date.now() + backoffMs(attempts)) : null;
    const reason = status === 'retrying' ? 'will-retry' : status === 'permanent' ? 'permanent-failure' : 'retry-exhausted';
    const lastError = redactMailError(`${err.code || err.name || 'MAIL_ERROR'}: ${err.message}`);
    await EmailOutbox.updateOne(
      { _id: record._id },
      { $set: { status, delivered: false, attempts, nextAttemptAt, lastError, reason } }
    );
    Object.assign(record, { status, delivered: false, attempts, nextAttemptAt, lastError, reason });
    logger.warn('email_outbox.delivery_failed', '邮件投递失败', {
      channel: channelConfig.channel,
      purpose: record.purpose,
      status,
      attempts,
      retryable,
    });
    return outcomeSummary(record);
  }
}

/**
 * @param {{to:string, subject:string, purpose:'verify'|'reset', link:string, audience?:'client'|'admin'}} input
 * @returns {Promise<{delivered:boolean, channel:string, status:string, reason?:string}>}
 */
async function sendEmail({ to, subject, purpose, link, audience }) {
  // L94：先生成/校验链接归属，缺失站点源或跨域直接抛错，绝不落库错误地址。
  assertLinkAudience(link, audience || 'client');
  const isolation = isInboxIsolationEnabled();
  const text = isolation
    ? `${subject}\n\n${link}\n`
    : `${subject}\n\n${String(link || '').replace(/token=[^\s&]+/, 'token=[REDACTED]')}\n`;
  const normalizedTo = String(to || '').trim().toLowerCase();
  const recipient = {
    to: isolation ? normalizedTo : '',
    toHash: hashIdentifier(normalizedTo),
    toMasked: maskEmail(normalizedTo),
  };
  const idempotencyKey = crypto
    .createHash('sha256')
    .update(`${purpose}|${recipient.toHash}|${link}`)
    .digest('hex');

  const channelConfig = resolveMailChannel();
  if (!channelConfig.configured) {
    return persistOutbox({
      recipient,
      subject,
      text,
      purpose,
      channel: 'test',
      reason: channelConfig.reason || 'no-real-channel-configured',
      audience,
    });
  }

  // 幂等：同 purpose/收件人/链接 的重复请求不重复投递。
  const existing = await EmailOutbox.findOne({ idempotencyKey }).lean();
  if (existing) {
    if (existing.status === 'delivered') {
      return outcomeSummary(existing, { duplicate: true });
    }
    // 已有待投递/重试中的记录：直接复用，不新建副本。
    if (['pending', 'retrying'].includes(existing.status)) {
      return outcomeSummary(existing, { duplicate: true });
    }
  }

  let record;
  try {
    const doc = {
      ...recipient,
      subject,
      text,
      purpose,
      audience: audience || 'client',
      channel: channelConfig.channel,
      status: 'pending',
      delivered: false,
      reason: 'queued',
      idempotencyKey,
    };
    if (!isolation) {
      doc.toEnvelope = vault.encrypt(normalizedTo, 'mail-outbox:recipient', String(process.env.CREDENTIAL_MASTER_KEY || ''));
    }
    record = await EmailOutbox.create(doc);
  } catch (err) {
    logger.warn('email_outbox.persist_failed', '邮件 outbox 落库失败', {
      stage: 'persist',
      purpose: purpose || '',
      reason: err && err.code ? String(err.code) : err && err.name ? String(err.name) : 'unknown',
    });
    return { delivered: false, channel: channelConfig.channel, status: 'failed', reason: 'outbox-persist-failed' };
  }

  return deliverOutboxRecord(record);
}

/**
 * G2 恢复：认领到期重试记录并重新投递（幂等键不变，供应商侧同样幂等）。
 * @returns {Promise<{scanned:number, delivered:number, failed:number, results:Array}>}
 */
async function recoverPendingEmails({ limit = 20, now = new Date(), maxAttempts = DEFAULT_MAX_ATTEMPTS } = {}) {
  const rows = await EmailOutbox.find({
    status: { $in: ['pending', 'retrying'] },
    $and: [{ $or: [{ nextAttemptAt: null }, { nextAttemptAt: { $lte: now } }] }],
  })
    .sort({ updatedAt: 1 })
    .limit(Math.max(1, Math.min(200, Number(limit) || 20)))
    .exec();

  const results = [];
  let delivered = 0;
  let failed = 0;
  for (const row of rows) {
    if (row.status === 'delivered') continue;
    const outcome = await deliverOutboxRecord(row, { maxAttempts });
    if (outcome.delivered) delivered += 1;
    else failed += 1;
    results.push({ id: String(row._id), status: outcome.status, attempts: outcome.attempts, delivered: outcome.delivered });
  }
  return { scanned: rows.length, delivered, failed, results };
}

module.exports = {
  sendEmail,
  realChannelConfigured,
  resolveMailChannel,
  isInboxIsolationEnabled,
  isPublicDeployment,
  deliverOutboxRecord,
  recoverPendingEmails,
  redactMailError,
  backoffMs,
};
