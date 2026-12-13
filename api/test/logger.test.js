'use strict';

/**
 * L50 结构化脱敏日志（单元）。
 * JSON 行含级别/事件/时间/服务；password/secret/token/apiKey/authorization 等敏感字段
 * 一律 [REDACTED]，且原始取值不得出现在输出中。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { logger } = require('../lib/logger');

function withEnv(env, fn) {
  const saved = { ...process.env };
  process.env = { ...saved, ...env };
  try {
    return fn();
  } finally {
    process.env = saved;
  }
}

function capture(fn) {
  const original = process.stdout.write.bind(process.stdout);
  let out = '';
  process.stdout.write = (chunk) => {
    out += String(chunk);
    return true;
  };
  try {
    fn();
  } finally {
    process.stdout.write = original;
  }
  return out;
}

test('JSON 行包含级别/事件/服务/时间，敏感字段与嵌套字段均脱敏', () => {
  const line = withEnv({ LOG_FORMAT: 'json', LOG_LEVEL: 'debug', NODE_ENV: 'production' }, () =>
    capture(() =>
      logger.info('server.start', '启动完成', {
        port: 81,
        password: 'Sup3r-Secret',
        nested: { apiKey: 'AK-LIVE-999', note: 'ok' },
        authorization: 'Bearer abc.def',
        user: { token: 'jwt-value' },
      })
    )
  ).trim();

  const record = JSON.parse(line);
  assert.equal(record.level, 'info');
  assert.equal(record.event, 'server.start');
  assert.equal(record.message, '启动完成');
  assert.equal(record.service, 'lumedrama-api');
  assert.ok(record.time);
  assert.equal(record.fields.port, 81);
  assert.equal(record.fields.password, '[REDACTED]');
  assert.equal(record.fields.nested.apiKey, '[REDACTED]');
  assert.equal(record.fields.authorization, '[REDACTED]');
  assert.equal(record.fields.user.token, '[REDACTED]');
  assert.equal(record.fields.nested.note, 'ok');

  for (const secret of ['Sup3r-Secret', 'AK-LIVE-999', 'abc.def', 'jwt-value']) {
    assert.equal(line.includes(secret), false, `日志泄露敏感取值：${secret}`);
  }
});

test('LOG_LEVEL=error 时 info 静默、error 输出', () => {
  const silent = withEnv({ LOG_FORMAT: 'json', LOG_LEVEL: 'error' }, () =>
    capture(() => logger.info('skip.me', '不应出现'))
  );
  assert.equal(silent, '');
  const loud = withEnv({ LOG_FORMAT: 'json', LOG_LEVEL: 'error' }, () =>
    capture(() => logger.error('db.down', '数据库不可用', { code: 'ECONNREFUSED' }))
  );
  assert.match(loud, /db\.down/);
});

test('text 格式可读且同样脱敏', () => {
  const out = withEnv({ LOG_FORMAT: 'text', LOG_LEVEL: 'info' }, () =>
    capture(() => logger.warn('payment.failed', '支付失败', { token: 'tok-123', amount: 49 }))
  );
  assert.match(out, /payment\.failed/);
  assert.match(out, /支付失败/);
  assert.match(out, /\[REDACTED\]/);
  assert.equal(out.includes('tok-123'), false);
});
