'use strict';

/**
 * G3 供应商语义级连接探针。
 *
 * 结果枚举（稳定契约，后台只允许 result==='ok' 时启用）：
 * - ok：2xx 且通过供应商语义校验（Stripe 余额、Resend 域列表、Telegram getMe、SMTP 登录等）
 * - unauthorized：401/535（密钥/令牌无效或未认证）
 * - forbidden：403（已认证但无权限，例如 Resend 域未验证/无权限）
 * - invalid：400/404/422 等请求或目标不存在
 * - not_found：显式 404
 * - rate_limited：429
 * - redirect：3xx（不视为成功，避免把跳转页当通道可用）
 * - timeout / dns / unreachable / tls / unsupported
 */

const net = require('node:net');
const tls = require('node:tls');

const HTTP_RESULT_BY_STATUS = (status) => {
  if (status >= 200 && status < 300) return 'ok';
  if (status === 400 || status === 422) return 'invalid';
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 409) return 'invalid';
  if (status === 429) return 'rate_limited';
  if (status >= 300 && status < 400) return 'redirect';
  if (status >= 500) return 'upstream_error';
  return 'invalid';
};

function classifyFetchError(err) {
  const code = String(err?.code || err?.cause?.code || '').toUpperCase();
  const message = String(err?.message || err?.cause?.message || err || '');
  if (code === 'ABORT_ERR' || /aborted|timeout/i.test(message)) return { result: 'timeout', detail: `请求超时：${message}` };
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || /getaddrinfo|name or service not known|nodename nor servname/i.test(message)) {
    return { result: 'dns', detail: `DNS 解析失败：${message}` };
  }
  if (
    code === 'CERT_HAS_EXPIRED' ||
    code === 'SELF_SIGNED_CERT_IN_CHAIN' ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    /certificate|self.signed|unable to verify/i.test(message)
  ) {
    return { result: 'tls', detail: `TLS 证书失败：${message}` };
  }
  return { result: 'unreachable', detail: `网络不可达：${code || message}` };
}

/**
 * 通用 HTTP 语义探针。alwaysResolve：永不抛出，失败也返回语义结果。
 */
async function semanticHttp({
  url,
  method = 'GET',
  headers = {},
  body = null,
  timeoutMs = 8000,
  redirect = 'manual',
} = {}) {
  let timer;
  try {
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), timeoutMs);
    const init = { method, signal: controller.signal, redirect, headers };
    if (body !== null && method !== 'GET' && method !== 'HEAD') init.body = typeof body === 'string' ? body : JSON.stringify(body);
    const res = await fetch(url, init);
    clearTimeout(timer);
    const result = HTTP_RESULT_BY_STATUS(res.status);
    // 语义口径：2xx=ok；3xx 重定向不视为成功；401/403/404/429/5xx 各自分类。
    return { result, status: res.status, detail: `HTTP ${res.status}`, provider: [] };
  } catch (err) {
    clearTimeout(timer);
    return { result: classifyFetchError(err).result, status: 0, detail: classifyFetchError(err).detail };
  }
}

// ===== Stripe =====

async function probeStripeSecretKey(value, options = {}) {
  const key = String(value || '').trim();
  if (!/^sk_(test|live)_[A-Za-z0-9]+$/.test(key)) {
    return { result: 'invalid', status: 0, detail: 'Stripe secret key 前缀/格式无效（需 sk_test_ 或 sk_live_）' };
  }
  const probe = await semanticHttp({
    url: 'https://api.stripe.com/v1/balance',
    headers: { Authorization: `Bearer ${key}` },
    ...options,
  });
  if (probe.result === 'ok') {
    return { result: 'ok', status: probe.status, detail: 'Stripe 余额接口认证通过', mode: key.startsWith('sk_test_') ? 'test' : 'live' };
  }
  return { ...probe, detail: `Stripe 认证失败：${probe.detail}` };
}

// ===== Resend =====

async function probeResendApiKey(value, options = {}) {
  const key = String(value || '').trim();
  if (!/^re_[A-Za-z0-9_-]{8,}$/.test(key)) {
    return { result: 'invalid', status: 0, detail: 'Resend API Key 形态无效（需 re_ 前缀）' };
  }
  const probe = await semanticHttp({
    url: 'https://api.resend.com/domains',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    ...options,
  });
  if (probe.result === 'ok') {
    return { result: 'ok', status: probe.status, detail: 'Resend 域列表认证通过（发件域需在 Resend 侧完成验证）' };
  }
  return { ...probe, detail: `Resend 认证失败：${probe.detail}` };
}

// ===== Telegram =====

async function probeTelegramBotToken(value, options = {}) {
  const token = String(value || '').trim();
  if (!/^\d{6,}:[A-Za-z0-9_-]{20,}$/.test(token)) {
    return { result: 'invalid', status: 0, detail: 'Telegram Bot Token 形态无效' };
  }
  const probe = await semanticHttp({
    url: `https://api.telegram.org/bot${encodeURIComponent(token)}/getMe`,
    ...options,
  });
  if (probe.result === 'ok') return { result: 'ok', status: probe.status, detail: 'Telegram getMe 认证通过' };
  return { ...probe, detail: `Telegram 认证失败：${probe.detail}` };
}

// ===== SMTP（真实协议登录测试，不发送邮件）=====

function smtpCommand(socket, payload, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('SMTP 命令超时')), timeoutMs);
    let buffer = '';
    const onData = (chunk) => {
      buffer += chunk.toString('utf8');
      // SMTP 终止行特征：状态码后跟空格（多行回复的中间行是 “-”）。
      const hasFinalLine = buffer.split(/\r?\n/).some((line) => /^\d{3} /.test(line));
      if (hasFinalLine) {
        cleanup();
        resolve(buffer.trim());
      }
    };
    const onError = (err) => {
      cleanup();
      reject(err);
    };
    const cleanup = () => {
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('error', onError);
    };
    socket.on('data', onData);
    socket.once('error', onError);
    socket.write(payload);
  });
}

function classifySmtpReply(text) {
  const first = String(text || '').split(/\r?\n/)[0] || '';
  const code = Number(first.slice(0, 3));
  if (Number.isNaN(code)) return { result: 'invalid', detail: `SMTP 响应无法解析：${first.slice(0, 80)}` };
  if (code === 235 || code === 250) return { result: 'ok', detail: `SMTP 认证通过（${code}）` };
  if (code === 535 || code === 530 || code === 538) return { result: 'unauthorized', detail: `SMTP 认证被拒（${code}）` };
  if (code === 553 || code === 550) return { result: 'forbidden', detail: `SMTP 目标/发件人被拒（${code}）` };
  if (code >= 500) return { result: 'unreachable', detail: `SMTP 服务错误（${code}）` };
  return { result: 'invalid', detail: `SMTP 非预期响应（${code}）` };
}

async function probeSmtpCredentials({ host, port, user, password, timeoutMs = 8000, tls: useTls = false }) {
  const targetHost = String(host || '').trim();
  const targetPort = Number(port);
  if (!targetHost || !Number.isInteger(targetPort) || targetPort <= 0) {
    return { result: 'invalid', status: 0, detail: 'SMTP 主机或端口无效' };
  }
  if (!user || !password) return { result: 'invalid', status: 0, detail: 'SMTP 用户或密码缺失' };

  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: targetHost, port: targetPort });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('SMTP TCP 连接超时'));
    }, timeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  }).then(async (socket) => {
    // 连接建立后的完整握手在下方执行；此处仅返回 socket。
    return socket;
  }).catch((err) => {
    const code = String(err?.code || '').toUpperCase();
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return { result: 'dns', detail: `SMTP DNS 失败：${err.message}` };
    if (code === 'ETIMEDOUT') return { result: 'timeout', detail: `SMTP 连接超时：${err.message}` };
    return { result: 'unreachable', detail: `SMTP 连接失败：${code || err.message}` };
  }).then(async (maybeSocket) => {
    if (!maybeSocket || typeof maybeSocket.write !== 'function') return maybeSocket; // 已是错误结果
    const socket = maybeSocket;
    try {
      const greeting = await smtpCommand(socket, '', timeoutMs);
      const ehlo = await smtpCommand(socket, 'EHLO lumedrama.local\r\n', timeoutMs);
      const starttls = /^250-STARTTLS/m.test(ehlo);
      const authPlain = /^250-AUTH .*PLAIN/im.test(ehlo) || /^250 AUTH .*PLAIN/im.test(ehlo);
      const authLogin = /^250-AUTH .*LOGIN/im.test(ehlo) || /^250 AUTH .*LOGIN/im.test(ehlo);
      if (!authPlain && !authLogin) {
        socket.end();
        return { result: 'unsupported', detail: 'SMTP 服务未宣告可用的 PLAIN/LOGIN 认证' };
      }
      let reply = '';
      if (authPlain) {
        const token = Buffer.from(`\u0000${user}\u0000${password}`).toString('base64');
        reply = await smtpCommand(socket, `AUTH PLAIN ${token}\r\n`, timeoutMs);
      } else {
        await smtpCommand(socket, 'AUTH LOGIN\r\n', timeoutMs);
        reply = await smtpCommand(socket, `${Buffer.from(user).toString('base64')}\r\n`, timeoutMs);
        reply = await smtpCommand(socket, `${Buffer.from(password).toString('base64')}\r\n`, timeoutMs);
      }
      socket.end();
      return classifySmtpReply(reply);
    } catch (err) {
      socket.destroy();
      const code = String(err?.code || '').toUpperCase();
      if (code === 'ETIMEDOUT') return { result: 'timeout', detail: `SMTP 握手超时：${err.message}` };
      return { result: 'unreachable', detail: `SMTP 握手失败：${err.message}` };
    }
  });
}

// ===== S3/R2/Spaces（批准驱动，真实桶读写删探针）=====

async function probeS3Bucket({ driver, bucket, region, endpoint, accessKey, secretKey, accountId, spaceName, timeoutMs = 10000 }) {
  const { createS3Adapter } = require('../services/object-storage');
  const resolved = createS3Adapter({
    driver,
    bucket,
    region,
    endpoint,
    accessKey,
    secretKey,
    accountId,
    spaceName,
    approved: true,
    cdnBase: '',
  });
  if (!resolved.configured) {
    return { result: 'invalid', status: 0, detail: `S3 探针未配置：${resolved.reason}` };
  }
  try {
    const probe = await resolved.adapter.putObject({
      key: `.lumedrama-probe/${Date.now().toString(36)}.txt`,
      body: Buffer.from('lumedrama-connectivity-probe'),
      contentType: 'text/plain',
    });
    await resolved.adapter.deleteObject({ key: probe.key });
    return { result: 'ok', status: 200, detail: '对象存储写入并删除探针对象成功' };
  } catch (err) {
    const code = String(err?.code || err?.name || '');
    if (code === 'AccessDenied' || code === 'Forbidden') return { result: 'forbidden', detail: `对象存储拒绝访问：${code}` };
    if (code === 'InvalidAccessKeyId' || code === 'SignatureDoesNotMatch') return { result: 'unauthorized', detail: `对象存储认证失败：${code}` };
    if (code === 'NoSuchBucket' || code === 'NotFound') return { result: 'not_found', detail: `对象存储目标不存在：${code}` };
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return { result: 'dns', detail: `对象存储 DNS 失败：${err.message}` };
    if (code === 'ETIMEDOUT' || code === 'AbortError') return { result: 'timeout', detail: `对象存储超时：${err.message}` };
    return { result: 'unreachable', detail: `对象存储不可达：${err.message}` };
  }
}

module.exports = {
  HTTP_RESULT_BY_STATUS,
  classifyFetchError,
  semanticHttp,
  probeStripeSecretKey,
  probeResendApiKey,
  probeTelegramBotToken,
  probeSmtpCredentials,
  probeS3Bucket,
};
