'use strict';

/**
 * L50 结构化日志（唯一出口）：JSON 行或可读文本，默认单流 stdout 供部署平台采集。
 *
 * 脱敏规则：字段名命中 password/passwd/secret/token/apiKey/api_key/authorization/
 * cookie/credential/cvv/card/otp/bearer 时整值替换为 [REDACTED]；消息中
 * `key=value` / `key: value` 形态的敏感赋值同样替换。任何日志不得携带这些原始取值。
 *
 * 环境变量：
 * - LOG_FORMAT=json|text（生产建议 json；未设置时按 NODE_ENV=production 决定）
 * - LOG_LEVEL=debug|info|warn|error（默认 info）
 */

const SENSITIVE_KEY = /passw(?:or)?d|secret|token|api[_-]?key|authorization|cookie|credential|cvv|card|otp|bearer/i;
const SENSITIVE_ASSIGN = /(passw(?:or)?d|secret|token|api[_-]?key|authorization|cookie|credential|cvv|card|otp)\s*[:=]\s*([^\s,;]+)/gi;

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const REDACTED = '[REDACTED]';

function redactValue(value) {
  return REDACTED;
}

function redactObject(input, { depth = 0, seen = new WeakSet() } = {}) {
  if (input === null || input === undefined) return input;
  if (typeof input === 'string') {
    return input.replace(SENSITIVE_ASSIGN, (match, key) => `${key}=${REDACTED}`);
  }
  if (typeof input !== 'object') return input;
  if (depth > 6 || seen.has(input)) return '[Circular]';
  seen.add(input);
  try {
    if (Array.isArray(input)) {
      return input.map((item) => redactObject(item, { depth: depth + 1, seen }));
    }
    const out = {};
    for (const [key, value] of Object.entries(input)) {
      out[key] = SENSITIVE_KEY.test(key) ? redactValue(value) : redactObject(value, { depth: depth + 1, seen });
    }
    return out;
  } finally {
    seen.delete(input);
  }
}

/** 对外暴露：路由/脚本可先脱敏再写入，避免把敏感字段带进 logger。 */
function redact(input) {
  return redactObject(input);
}

function resolveLevel(env = process.env) {
  const raw = String(env.LOG_LEVEL || (env.NODE_ENV === 'production' ? 'info' : 'info')).toLowerCase();
  return LEVELS[raw] ?? LEVELS.info;
}

function resolveFormat(env = process.env) {
  const raw = String(env.LOG_FORMAT || (env.NODE_ENV === 'production' ? 'json' : 'text')).toLowerCase();
  return raw === 'json' ? 'json' : 'text';
}

function emit(level, event, message, fields, env = process.env) {
  if (LEVELS[level] < resolveLevel(env)) return;
  const safeFields = redactObject(fields);
  const safeMessage = String(message).replace(SENSITIVE_ASSIGN, (match, key) => `${key}=${REDACTED}`);
  if (resolveFormat(env) === 'json') {
    const record = {
      time: new Date().toISOString(),
      level,
      service: 'lumedrama-api',
      event,
      message: safeMessage,
      fields: safeFields,
    };
    process.stdout.write(`${JSON.stringify(record)}\n`);
    return;
  }
  const extra = safeFields && Object.keys(safeFields).length ? ` ${JSON.stringify(safeFields)}` : '';
  process.stdout.write(`[${new Date().toISOString()}] ${level.toUpperCase()} ${event} ${safeMessage}${extra}\n`);
}

const logger = {
  debug: (event, message, fields) => emit('debug', event, message, fields),
  info: (event, message, fields) => emit('info', event, message, fields),
  warn: (event, message, fields) => emit('warn', event, message, fields),
  error: (event, message, fields) => emit('error', event, message, fields),
};

module.exports = { logger, redact, redactObject, resolveFormat, resolveLevel, REDACTED };
