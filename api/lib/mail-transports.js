'use strict';

/**
 * G2 真实邮件传输适配器（Resend HTTPS / SMTP 协议），无第三方运行时依赖。
 *
 * 设计边界：
 * - 传输层只负责“把邮件交给供应商”，幂等键与状态机由 mailer/EmailOutbox 统一管理；
 * - 失败按可重试/永久分类：网络、超时、429、5xx 可重试；认证/权限/参数错误永久失败；
 * - SMTP 走真实协议握手（EHLO/AUTH/MAIL/RCPT/DATA），测试可对本地合成服务器端到端验证；
 * - Resend 默认 https://api.resend.com，允许 RESEND_BASE_URL 覆盖（自测/代理，不改变生产默认）。
 */

const net = require('node:net');
const tls = require('node:tls');
const crypto = require('node:crypto');

class MailTransportError extends Error {
  constructor(message, { retryable = false, code = 'MAIL_TRANSPORT_ERROR', status = 0 } = {}) {
    super(message);
    this.name = 'MailTransportError';
    this.code = code;
    this.retryable = retryable;
    this.status = status;
  }
}

function classifyHttpFailure(status, detail) {
  const code = `HTTP_${status}`;
  if ([401, 403].includes(status)) {
    return new MailTransportError(`供应商拒绝认证/授权：${detail}`, { retryable: false, code, status });
  }
  if ([400, 404, 422].includes(status)) {
    return new MailTransportError(`供应商拒绝请求参数：${detail}`, { retryable: false, code, status });
  }
  if (status === 429 || status >= 500) {
    return new MailTransportError(`供应商暂时不可用：${detail}`, { retryable: true, code, status });
  }
  return new MailTransportError(`供应商返回意外状态 ${status}：${detail}`, { retryable: false, code, status });
}

// ===== Resend =====

async function sendViaResend({
  apiKey,
  from,
  to,
  subject,
  text,
  idempotencyKey,
  baseUrl = String(process.env.RESEND_BASE_URL || 'https://api.resend.com').replace(/\/$/, ''),
  timeoutMs = 15000,
}) {
  const key = String(apiKey || '').trim();
  if (!key) throw new MailTransportError('Resend API Key 未配置', { code: 'RESEND_NOT_CONFIGURED' });
  if (!/^re_[A-Za-z0-9_-]{8,}$/.test(key)) {
    throw new MailTransportError('Resend API Key 形态无效', { retryable: false, code: 'RESEND_KEY_INVALID' });
  }
  if (!from || !to) throw new MailTransportError('Resend 发件/收件地址缺失', { code: 'RESEND_ADDRESS_REQUIRED' });

  let timer;
  try {
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), timeoutMs);
    const res = await fetch(`${baseUrl}/emails`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': String(idempotencyKey || crypto.randomUUID()),
      },
      body: JSON.stringify({ from, to: [to], subject, text }),
    });
    clearTimeout(timer);
    const payload = await res.json().catch(() => ({}));
    if (res.ok) {
      return { providerMessageId: String(payload?.id || ''), provider: 'resend' };
    }
    const detail = String(payload?.message || payload?.error || `HTTP ${res.status}`);
    throw classifyHttpFailure(res.status, detail);
  } catch (err) {
    clearTimeout(timer);
    if (err instanceof MailTransportError) throw err;
    const code = String(err?.code || '').toUpperCase();
    if (code === 'ABORT_ERR' || /aborted|timeout/i.test(String(err?.message))) {
      throw new MailTransportError(`Resend 请求超时：${err.message}`, { retryable: true, code: 'RESEND_TIMEOUT' });
    }
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || /getaddrinfo/i.test(String(err?.message))) {
      throw new MailTransportError(`Resend DNS 解析失败：${err.message}`, { retryable: true, code: 'RESEND_DNS' });
    }
    throw new MailTransportError(`Resend 网络失败：${err.message}`, { retryable: true, code: 'RESEND_NETWORK' });
  }
}

// ===== SMTP =====

function smtpWrite(socket, payload) {
  return new Promise((resolve, reject) => {
    socket.write(payload, (err) => (err ? reject(err) : resolve()));
  });
}

function smtpReadReply(socket, timeoutMs) {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => {
      cleanup();
      reject(new MailTransportError('SMTP 响应超时', { retryable: true, code: 'SMTP_TIMEOUT' }));
    }, timeoutMs);
    const onData = (chunk) => {
      buffer += chunk.toString('utf8');
      if (buffer.split(/\r?\n/).some((line) => /^\d{3} /.test(line))) {
        cleanup();
        resolve(buffer.trim());
      }
    };
    const onError = (err) => {
      cleanup();
      reject(new MailTransportError(`SMTP 连接错误：${err.code || err.message}`, { retryable: true, code: 'SMTP_NETWORK' }));
    };
    const cleanup = () => {
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('error', onError);
    };
    socket.on('data', onData);
    socket.once('error', onError);
  });
}

function classifySmtpCode(reply) {
  const first = String(reply || '').split(/\r?\n/)[0] || '';
  const code = Number(first.slice(0, 3));
  if (Number.isNaN(code)) return { ok: false, permanent: true, message: `SMTP 响应无法解析：${first.slice(0, 80)}` };
  if (code < 400) return { ok: true, code, message: first };
  if (code === 421 || code === 450 || code === 451 || code === 452) {
    return { ok: false, permanent: false, code, message: first };
  }
  return { ok: false, permanent: true, code, message: first };
}

async function smtpConnect({ host, port, timeoutMs, implicitTls }) {
  const connectOptions = { host, port: Number(port) };
  const socket = implicitTls ? tls.connect({ ...connectOptions, servername: host }) : net.connect(connectOptions);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new MailTransportError(`SMTP 连接超时：${host}:${port}`, { retryable: true, code: 'SMTP_TIMEOUT' }));
    }, timeoutMs);
    socket.once('secureConnect', () => {
      clearTimeout(timer);
      resolve();
    });
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve();
    });
    socket.once('error', (err) => {
      clearTimeout(timer);
      const code = String(err.code || '').toUpperCase();
      if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
        reject(new MailTransportError(`SMTP DNS 解析失败：${host}`, { retryable: true, code: 'SMTP_DNS' }));
      } else {
        reject(new MailTransportError(`SMTP 连接失败：${err.code || err.message}`, { retryable: true, code: 'SMTP_NETWORK' }));
      }
    });
  });
  return socket;
}

async function buildSmtpMessage({ from, to, subject, text, messageId }) {
  const header = [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${subject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    `Message-ID: ${messageId}`,
    `Date: ${new Date().toUTCString()}`,
    '',
    String(text || ''),
  ].join('\r\n');
  // SMTP DATA 转义：单独一行的 "." 必须写成 "..".
  return header.replace(/(^|\r\n)\./g, '$1..');
}

async function sendViaSmtp({
  host,
  port,
  user,
  password,
  from,
  to,
  subject,
  text,
  timeoutMs = Number(process.env.SMTP_TIMEOUT_MS) > 0 ? Number(process.env.SMTP_TIMEOUT_MS) : 15000,
  implicitTls = Number(port) === 465,
}) {
  const targetHost = String(host || '').trim();
  const targetPort = Number(port);
  if (!targetHost || !Number.isInteger(targetPort) || targetPort <= 0) {
    throw new MailTransportError('SMTP 主机或端口未配置', { code: 'SMTP_NOT_CONFIGURED' });
  }
  if (!user || !password) throw new MailTransportError('SMTP 认证信息未配置', { code: 'SMTP_AUTH_NOT_CONFIGURED' });

  let socket = null;
  try {
    socket = await smtpConnect({ host: targetHost, port: targetPort, timeoutMs, implicitTls });
    let reply = await smtpReadReply(socket, timeoutMs); // 220 greeting
    const greeting = classifySmtpCode(reply);
    if (!greeting.ok) throw new MailTransportError(`SMTP 问候失败：${greeting.message}`, { retryable: false, code: 'SMTP_GREETING' });

    await smtpWrite(socket, `EHLO lumedrama.local\r\n`);
    const ehlo = await smtpReadReply(socket, timeoutMs);
    const ehloStatus = classifySmtpCode(ehlo);
    if (!ehloStatus.ok) throw new MailTransportError(`SMTP EHLO 被拒：${ehloStatus.message}`, { retryable: false, code: 'SMTP_EHLO' });

    let tlsSocket = socket;
    if (!implicitTls && /^250-STARTTLS/m.test(ehlo)) {
      await smtpWrite(socket, 'STARTTLS\r\n');
      const starttls = await smtpReadReply(socket, timeoutMs);
      if (!classifySmtpCode(starttls).ok) {
        throw new MailTransportError(`SMTP STARTTLS 被拒：${starttls}`, { retryable: false, code: 'SMTP_STARTTLS' });
      }
      tlsSocket = tls.connect({ socket, servername: targetHost });
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new MailTransportError('STARTTLS 升级超时', { retryable: true, code: 'SMTP_TLS_TIMEOUT' })), timeoutMs);
        tlsSocket.once('secureConnect', () => {
          clearTimeout(timer);
          resolve();
        });
        tlsSocket.once('error', (err) => {
          clearTimeout(timer);
          reject(new MailTransportError(`STARTTLS 升级失败：${err.code || err.message}`, { retryable: false, code: 'SMTP_TLS' }));
        });
      });
      await smtpWrite(tlsSocket, `EHLO lumedrama.local\r\n`);
      const ehlo2 = await smtpReadReply(tlsSocket, timeoutMs);
      if (!classifySmtpCode(ehlo2).ok) throw new MailTransportError(`SMTP 二次 EHLO 被拒：${ehlo2}`, { retryable: false, code: 'SMTP_EHLO' });
      socket = tlsSocket;
    }

    const authPlain = /^250-AUTH[^\r\n]*PLAIN/im.test(ehlo) || /^250 AUTH[^\r\n]*PLAIN/im.test(ehlo);
    const authLogin = /^250-AUTH[^\r\n]*LOGIN/im.test(ehlo) || /^250 AUTH[^\r\n]*LOGIN/im.test(ehlo);
    if (!authPlain && !authLogin) {
      throw new MailTransportError('SMTP 服务未提供 PLAIN/LOGIN 认证', { retryable: false, code: 'SMTP_AUTH_UNSUPPORTED' });
    }
    let authReply = '';
    if (authPlain) {
      const token = Buffer.from(`\u0000${user}\u0000${password}`).toString('base64');
      await smtpWrite(socket, `AUTH PLAIN ${token}\r\n`);
      authReply = await smtpReadReply(socket, timeoutMs);
    } else {
      await smtpWrite(socket, 'AUTH LOGIN\r\n');
      await smtpReadReply(socket, timeoutMs);
      await smtpWrite(socket, `${Buffer.from(user).toString('base64')}\r\n`);
      await smtpReadReply(socket, timeoutMs);
      await smtpWrite(socket, `${Buffer.from(password).toString('base64')}\r\n`);
      authReply = await smtpReadReply(socket, timeoutMs);
    }
    const auth = classifySmtpCode(authReply);
    if (!auth.ok) {
      const permanent = [535, 530, 538].includes(Number(auth.code));
      throw new MailTransportError(
        `SMTP 认证失败：${auth.message}`,
        { retryable: !permanent, code: 'SMTP_AUTH_REJECTED', status: Number(auth.code) || 0 }
      );
    }

    await smtpWrite(socket, `MAIL FROM:<${from}>\r\n`);
    const mailFrom = await smtpReadReply(socket, timeoutMs);
    if (!classifySmtpCode(mailFrom).ok) {
      throw new MailTransportError(`SMTP 发件人被拒：${mailFrom}`, { retryable: false, code: 'SMTP_MAIL_FROM', status: Number(classifySmtpCode(mailFrom).code) || 0 });
    }
    await smtpWrite(socket, `RCPT TO:<${to}>\r\n`);
    const rcpt = await smtpReadReply(socket, timeoutMs);
    const rcptStatus = classifySmtpCode(rcpt);
    if (!rcptStatus.ok) {
      throw new MailTransportError(`SMTP 收件人被拒：${rcpt}`, {
        retryable: !rcptStatus.permanent,
        code: 'SMTP_RCPT_REJECTED',
        status: Number(rcptStatus.code) || 0,
      });
    }
    await smtpWrite(socket, 'DATA\r\n');
    const dataGo = await smtpReadReply(socket, timeoutMs);
    if (!classifySmtpCode(dataGo).ok) {
      throw new MailTransportError(`SMTP 拒绝接收正文：${dataGo}`, { retryable: false, code: 'SMTP_DATA_REJECTED' });
    }
    const messageId = `<${crypto.randomUUID()}@lumedrama.local>`;
    await smtpWrite(socket, `${await buildSmtpMessage({ from, to, subject, text, messageId })}\r\n.\r\n`);
    const accepted = await smtpReadReply(socket, timeoutMs);
    const acceptedStatus = classifySmtpCode(accepted);
    if (!acceptedStatus.ok) {
      throw new MailTransportError(`SMTP 正文被拒：${accepted}`, {
        retryable: !acceptedStatus.permanent,
        code: 'SMTP_DATA_FAILED',
        status: Number(acceptedStatus.code) || 0,
      });
    }
    await smtpWrite(socket, 'QUIT\r\n').catch(() => {});
    return { providerMessageId: messageId, provider: 'smtp' };
  } finally {
    if (socket) socket.destroy();
  }
}

module.exports = { MailTransportError, sendViaResend, sendViaSmtp, buildSmtpMessage, classifySmtpCode };
