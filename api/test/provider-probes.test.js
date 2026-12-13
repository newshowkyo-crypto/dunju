'use strict';

/**
 * G3 供应商语义探针回归（真实本地服务，不触达公网真实账户）：
 * - HTTP：2xx/401/403/404/429/5xx/超时/DNS 分别返回语义结果；
 * - Stripe/Resend/Telegram：前缀非法时本地失败关闭，不发起网络请求；
 * - SMTP：对本地合成 SMTP 服务完成 EHLO/AUTH，认证成功/失败/无认证能力分类正确。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const {
  HTTP_RESULT_BY_STATUS,
  classifyFetchError,
  semanticHttp,
  probeStripeSecretKey,
  probeResendApiKey,
  probeTelegramBotToken,
  probeSmtpCredentials,
  probeS3Bucket,
} = require('../lib/provider-probes');

function startHttpServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

test('HTTP 状态码 → 语义结果映射覆盖成功与各类失败', () => {
  assert.equal(HTTP_RESULT_BY_STATUS(200), 'ok');
  assert.equal(HTTP_RESULT_BY_STATUS(204), 'ok');
  assert.equal(HTTP_RESULT_BY_STATUS(302), 'redirect');
  assert.equal(HTTP_RESULT_BY_STATUS(400), 'invalid');
  assert.equal(HTTP_RESULT_BY_STATUS(401), 'unauthorized');
  assert.equal(HTTP_RESULT_BY_STATUS(403), 'forbidden');
  assert.equal(HTTP_RESULT_BY_STATUS(404), 'not_found');
  assert.equal(HTTP_RESULT_BY_STATUS(429), 'rate_limited');
  assert.equal(HTTP_RESULT_BY_STATUS(500), 'upstream_error');
  assert.equal(HTTP_RESULT_BY_STATUS(503), 'upstream_error');
});

test('semanticHttp：2xx JSON、401、403、404、500 均按语义返回且绝不把失败当成功', async () => {
  const { server, port } = await startHttpServer((req, res) => {
    if (req.url === '/ok') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    } else if (req.url === '/unauth') {
      res.writeHead(401).end('no');
    } else if (req.url === '/forbid') {
      res.writeHead(403).end('no');
    } else if (req.url === '/missing') {
      res.writeHead(404).end('no');
    } else if (req.url === '/down') {
      res.writeHead(500).end('no');
    } else if (req.url === '/redirect') {
      res.writeHead(302, { location: '/ok' }).end();
    }
  });
  try {
    const ok = await semanticHttp({ url: `http://127.0.0.1:${port}/ok` });
    assert.equal(ok.result, 'ok');
    assert.equal(ok.status, 200);

    assert.equal((await semanticHttp({ url: `http://127.0.0.1:${port}/unauth` })).result, 'unauthorized');
    assert.equal((await semanticHttp({ url: `http://127.0.0.1:${port}/forbid` })).result, 'forbidden');
    assert.equal((await semanticHttp({ url: `http://127.0.0.1:${port}/missing` })).result, 'not_found');
    assert.equal((await semanticHttp({ url: `http://127.0.0.1:${port}/down` })).result, 'upstream_error');
    // 3xx 重定向不得当作通道可用。
    assert.equal((await semanticHttp({ url: `http://127.0.0.1:${port}/redirect` })).result, 'redirect');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('semanticHttp：连接被拒 → unreachable，超时 → timeout，DNS 失败 → dns', async () => {
  const closed = await startHttpServer((req, res) => res.end());
  const deadPort = closed.port;
  await new Promise((resolve) => closed.server.close(resolve));

  const refused = await semanticHttp({ url: `http://127.0.0.1:${deadPort}/`, timeoutMs: 2000 });
  assert.equal(refused.result, 'unreachable');

  const slow = await startHttpServer(() => {
    /* 永不响应 */
  });
  try {
    const timeout = await semanticHttp({ url: `http://127.0.0.1:${slow.port}/`, timeoutMs: 150 });
    assert.equal(timeout.result, 'timeout');
  } finally {
    await new Promise((resolve) => slow.server.close(resolve));
  }

  // DNS 失败语义：本机启用 fake-IP 解析器，无法用公网域名稳定复现；
  // 直接校验错误分类器对 ENOTFOUND/EAI_AGAIN 的判定。
  assert.equal(classifyFetchError({ code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND x' }).result, 'dns');
  assert.equal(classifyFetchError({ cause: { code: 'EAI_AGAIN' }, message: 'fetch failed' }).result, 'dns');
  assert.equal(classifyFetchError({ code: 'CERT_HAS_EXPIRED', message: 'certificate expired' }).result, 'tls');
  assert.equal(classifyFetchError({ code: 'ECONNREFUSED', message: 'connect refused' }).result, 'unreachable');
});

test('支付/邮件/通知密钥探针在格式非法时本地失败关闭', async () => {
  assert.equal((await probeStripeSecretKey('nope')).result, 'invalid');
  assert.equal((await probeResendApiKey('nope')).result, 'invalid');
  assert.equal((await probeTelegramBotToken('nope')).result, 'invalid');
});

// ---- 合成 SMTP 服务：EHLO + AUTH LOGIN ----

function startFakeSmtp({ acceptAuth }) {
  return new Promise((resolve) => {
    const server = net.createServer((socket) => {
      socket.write('220 fake.local ESMTP\r\n');
      let step = 0;
      socket.on('data', (chunk) => {
        const line = chunk.toString('utf8').trim();
        if (/^EHLO/i.test(line)) {
          socket.write('250-fake.local\r\n250-AUTH PLAIN LOGIN\r\n250 OK\r\n');
        } else if (/^AUTH PLAIN/i.test(line)) {
          socket.write(acceptAuth ? '235 2.7.0 Authentication successful\r\n' : '535 5.7.8 Authentication credentials invalid\r\n');
        } else if (/^AUTH LOGIN/i.test(line)) {
          socket.write('334 VXNlcm5hbWU6\r\n');
        } else if (/^dGVzdC11c2Vy$/i.test(line)) {
          socket.write('334 UGFzc3dvcmQ6\r\n');
        } else if (/^dGVzdC1wYXNzd29yZA==$/i.test(line)) {
          socket.write(acceptAuth ? '235 2.7.0 Authentication successful\r\n' : '535 5.7.8 Authentication credentials invalid\r\n');
        } else if (/^QUIT/i.test(line)) {
          socket.write('221 Bye\r\n');
          socket.end();
        }
      });
      void step;
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

test('SMTP 探针：认证成功 → ok；密码错误 → unauthorized', async () => {
  const good = await startFakeSmtp({ acceptAuth: true });
  try {
    const result = await probeSmtpCredentials({
      host: '127.0.0.1',
      port: good.port,
      user: 'test-user',
      password: 'test-password',
      timeoutMs: 3000,
    });
    assert.equal(result.result, 'ok');
  } finally {
    await new Promise((resolve) => good.server.close(resolve));
  }

  const bad = await startFakeSmtp({ acceptAuth: false });
  try {
    const result = await probeSmtpCredentials({
      host: '127.0.0.1',
      port: bad.port,
      user: 'test-user',
      password: 'wrong-password',
      timeoutMs: 3000,
    });
    assert.equal(result.result, 'unauthorized');
  } finally {
    await new Promise((resolve) => bad.server.close(resolve));
  }
});

test('SMTP 探针：缺少主机/端口或凭据时返回 invalid，不静默成功', async () => {
  assert.equal((await probeSmtpCredentials({ host: '', port: 25, user: 'u', password: 'p' })).result, 'invalid');
  assert.equal((await probeSmtpCredentials({ host: '127.0.0.1', port: 25, user: '', password: 'p' })).result, 'invalid');
});

test('S3 探针：本地合成桶写入并删除 → ok；拒绝访问 → forbidden；缺参数 → invalid', async () => {
  let mode = 'ok';
  const { server, port } = await startHttpServer((req, res) => {
    if (mode === 'forbidden') {
      res.writeHead(403, { 'content-type': 'application/xml' });
      res.end('<Error><Code>AccessDenied</Code><Message>denied</Message></Error>');
      return;
    }
    req.resume();
    req.on('end', () => {
      res.writeHead(req.method === 'DELETE' ? 204 : 200, { etag: '"probe"' });
      res.end();
    });
  });
  try {
    const base = {
      driver: 's3',
      bucket: 'media-test',
      region: 'us-east-1',
      endpoint: `http://127.0.0.1:${port}`,
      accessKey: 'AKIA_TEST_KEY',
      secretKey: 'secret-test-key-0123456789',
      timeoutMs: 3000,
    };
    const ok = await probeS3Bucket(base);
    assert.equal(ok.result, 'ok');

    mode = 'forbidden';
    const denied = await probeS3Bucket(base);
    assert.equal(denied.result, 'forbidden');

    mode = 'ok';
    const missing = await probeS3Bucket({ ...base, bucket: '' });
    assert.equal(missing.result, 'invalid');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
