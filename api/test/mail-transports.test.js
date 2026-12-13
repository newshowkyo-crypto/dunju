'use strict';

/**
 * G2 真实邮件传输与投递状态机回归。
 *
 * - SMTP：对本地合成服务器完成 EHLO/AUTH/MAIL/RCPT/DATA，验证正文、Message-ID、
 *   可重试失败（连接中断）与永久失败（认证拒绝）分类；
 * - Resend：对本地 HTTP 端点验证请求体、鉴权头、Idempotency-Key 透传与供应商消息 ID；
 * - 幂等/脱敏/恢复：同键重复请求不重复投递；非隔离记录只存掩码与加密信封；
 *   retrying 记录可被 recoverPendingEmails 在到期后恢复为 delivered。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const http = require('node:http');
const mongoose = require('mongoose');
const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');

const MASTER_KEY = 'g2-mail-master-key-0123456789abcdef';
const LINK = 'https://h5.example/reset-password?token=G2-SECRET-TOKEN';

let smtpServer;
let smtpPort;
let smtpMode; // accept | close | reject-auth | reject-rcpt
let receivedMail;
let resendServer;
let resendPort;
let resendRequests;

function startSmtp() {
  return new Promise((resolve) => {
    const server = net.createServer((socket) => {
      // 客户端超时/中断时静默吞掉 RST，避免测试进程未捕获异常。
      socket.on('error', () => {});
      if (smtpMode === 'close') {
        socket.destroy();
        return;
      }
      let buffer = '';
      let dataPhase = false;
      socket.write('220 fake.local ESMTP\r\n');
      socket.on('data', (chunk) => {
        if (dataPhase) {
          buffer += chunk.toString('utf8');
          if (buffer.includes('\r\n.\r\n')) {
            dataPhase = false;
            receivedMail = buffer.replace(/\r\n\.\r\n$/, '');
            socket.write('250 2.0.0 Ok: queued\r\n');
            buffer = '';
          }
          return;
        }
        const text = chunk.toString('utf8');
        const line = text.trim();
        if (/^EHLO/i.test(line)) {
          socket.write('250-fake.local\r\n250-AUTH PLAIN LOGIN\r\n250 OK\r\n');
        } else if (/^AUTH PLAIN/i.test(line)) {
          socket.write(smtpMode === 'reject-auth' ? '535 5.7.8 Authentication credentials invalid\r\n' : '235 2.7.0 Authentication successful\r\n');
        } else if (/^MAIL FROM/i.test(line)) {
          socket.write('250 2.1.0 Ok\r\n');
        } else if (/^RCPT TO/i.test(line)) {
          if (smtpMode === 'reject-rcpt') socket.write('550 5.1.1 User unknown\r\n');
          else socket.write('250 2.1.5 Ok\r\n');
        } else if (/^DATA/i.test(line)) {
          dataPhase = true;
          buffer = '';
          socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
        } else if (/^QUIT/i.test(line)) {
          socket.write('221 Bye\r\n');
          socket.end();
        }
      });
    });
    server.listen(0, '127.0.0.1', () => {
      smtpPort = server.address().port;
      smtpServer = server;
      resolve(server);
    });
  });
}

function startResendStub() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        resendRequests.push({ method: req.method, url: req.url, headers: req.headers, body });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'resend-msg-1' }));
      });
    });
    server.listen(0, '127.0.0.1', () => {
      resendPort = server.address().port;
      resendServer = server;
      resolve(server);
    });
  });
}

let token;
before(async () => {
  process.env.CREDENTIAL_MASTER_KEY = MASTER_KEY;
  process.env.JWT_SECRET = 'g2-jwt-secret-0123456789abcdef';
  process.env.FRONTEND_URL = 'https://h5.example';
  process.env.ADMIN_URL = 'https://admin.example.com';
  process.env.NODE_ENV = 'production';
  process.env.MAIL_INBOX_ISOLATION = '0';
  delete process.env.APP_DEPLOYMENT;
  delete process.env.SMTP_URL;

  const uri = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test', null, '_g2_mail');
  await connectTestMongoose(uri);
  await startSmtp();
  await startResendStub();
});

after(async () => {
  if (smtpServer) await new Promise((resolve) => smtpServer.close(resolve));
  if (resendServer) await new Promise((resolve) => resendServer.close(resolve));
  await dropGuarded(mongoose.connection);
  await mongoose.disconnect();
});

function smtpEnv() {
  return {
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: String(smtpPort),
    SMTP_USER: 'mailer@lumedrama.local',
    SMTP_PASSWORD: 'g2-smtp-password',
    MAIL_FROM: 'no-reply@lumedrama.example',
    // 合成服务器故意不响应时快速失败，避免测试等待完整生产超时。
    SMTP_TIMEOUT_MS: '2000',
  };
}

test('SMTP 成功投递：状态 delivered、正文被服务端接收、非隔离记录脱敏且带加密信封', async () => {
  smtpMode = 'accept';
  receivedMail = null;
  Object.assign(process.env, smtpEnv());
  delete process.env.RESEND_API_KEY;
  const EmailOutbox = require('../models/EmailOutbox');
  await EmailOutbox.deleteMany({});
  const { sendEmail } = require('../lib/mailer');

  const outcome = await sendEmail({ to: 'User@Example.TEST', subject: 'G2 reset', purpose: 'reset', link: LINK });
  assert.equal(outcome.delivered, true);
  assert.equal(outcome.channel, 'smtp');
  assert.equal(outcome.status, 'delivered');
  assert.ok(outcome.providerMessageId.startsWith('<'), '应回传 Message-ID');

  assert.ok(receivedMail, '合成 SMTP 服务器必须收到 DATA 正文');
  assert.ok(receivedMail.includes('From: no-reply@lumedrama.example'));
  assert.ok(receivedMail.includes('To: user@example.test'));
  assert.ok(receivedMail.includes('Subject: G2 reset'));
  assert.ok(receivedMail.includes('token=[REDACTED]'), '出站正文必须脱敏');

  const record = await EmailOutbox.findOne({ idempotencyKey: { $ne: null } }).lean();
  assert.equal(record.status, 'delivered');
  assert.equal(record.delivered, true);
  assert.equal(record.to, '', '非隔离不得保存原始收件地址');
  assert.ok(record.toMasked.includes('*'));
  assert.equal(record.toEnvelope && record.toEnvelope.v, 'v1', '恢复重试需要加密信封');
  assert.ok(!JSON.stringify(record).includes('User@Example.TEST'));
  assert.ok(!JSON.stringify(record).includes('G2-SECRET-TOKEN'));
});

test('Resend HTTPS 适配器：请求体、鉴权与幂等头正确，回传供应商消息 ID', async () => {
  smtpMode = 'accept';
  resendRequests = [];
  process.env.RESEND_API_KEY = 're_g2test_abcdefghijklmnop';
  process.env.RESEND_BASE_URL = `http://127.0.0.1:${resendPort}`;
  const EmailOutbox = require('../models/EmailOutbox');
  await EmailOutbox.deleteMany({});
  const { sendEmail } = require('../lib/mailer');

  const outcome = await sendEmail({ to: 'resend@example.test', subject: 'G2 resend', purpose: 'verify', link: LINK });
  assert.equal(outcome.delivered, true);
  assert.equal(outcome.channel, 'resend');
  assert.equal(outcome.providerMessageId, 'resend-msg-1');
  assert.equal(resendRequests.length, 1);
  const request = resendRequests[0];
  assert.equal(request.method, 'POST');
  assert.equal(request.url, '/emails');
  assert.equal(request.headers.authorization, 'Bearer re_g2test_abcdefghijklmnop');
  assert.ok(request.headers['idempotency-key'], 'Resend 请求必须携带 Idempotency-Key');
  const body = JSON.parse(request.body);
  assert.deepEqual(body.to, ['resend@example.test']);
  assert.equal(body.from, 'no-reply@lumedrama.example');
  assert.ok(body.text.includes('token=[REDACTED]'));

  const record = await EmailOutbox.findOne({ channel: 'resend' }).lean();
  assert.equal(record.idempotencyKey, request.headers['idempotency-key']);
});

test('幂等：同 purpose/收件人/链接 的重复请求不重复投递', async () => {
  resendRequests = [];
  const EmailOutbox = require('../models/EmailOutbox');
  await EmailOutbox.deleteMany({});
  const { sendEmail } = require('../lib/mailer');

  const first = await sendEmail({ to: 'dup@example.test', subject: 'dup', purpose: 'verify', link: LINK });
  const second = await sendEmail({ to: 'dup@example.test', subject: 'dup', purpose: 'verify', link: LINK });
  assert.equal(first.delivered, true);
  assert.equal(second.duplicate, true);
  assert.equal(second.delivered, true);
  assert.equal(resendRequests.length, 1, '重复请求不得再次调用供应商');
  assert.equal(await EmailOutbox.countDocuments({}), 1);
});

test('可重试失败进入 retrying，recoverPendingEmails 到期后恢复为 delivered', async () => {
  smtpMode = 'close';
  receivedMail = null;
  Object.assign(process.env, smtpEnv());
  delete process.env.RESEND_API_KEY;
  delete process.env.RESEND_BASE_URL;
  const EmailOutbox = require('../models/EmailOutbox');
  await EmailOutbox.deleteMany({});
  const { sendEmail, recoverPendingEmails } = require('../lib/mailer');

  const outcome = await sendEmail({ to: 'retry@example.test', subject: 'retry', purpose: 'reset', link: LINK });
  assert.equal(outcome.delivered, false);
  assert.equal(outcome.status, 'retrying');
  assert.equal(outcome.attempts, 1);

  const pending = await EmailOutbox.findOne({ status: 'retrying' }).lean();
  assert.ok(pending, '应存在待恢复记录');
  assert.equal(pending.status, 'retrying');
  assert.ok(pending.nextAttemptAt.getTime() > Date.now(), '必须有下次尝试时间');
  assert.ok(pending.lastError.length > 0);
  assert.ok(!pending.lastError.includes('retry@example.test'), 'lastError 必须脱敏');

  smtpMode = 'accept';
  const recovered = await recoverPendingEmails({ limit: 5, now: new Date(Date.now() + 60_000) });
  assert.equal(recovered.scanned, 1);
  assert.equal(recovered.delivered, 1);
  assert.ok(receivedMail, '恢复投递必须真正送达合成服务器');

  const done = await EmailOutbox.findById(pending._id).lean();
  assert.equal(done.status, 'delivered');
  assert.equal(done.delivered, true);
  assert.equal(done.attempts, 2);
  assert.equal(done.deliveredAt instanceof Date, true);
});

test('永久失败：SMTP 认证被拒 → permanent，不安排重试', async () => {
  smtpMode = 'reject-auth';
  const EmailOutbox = require('../models/EmailOutbox');
  await EmailOutbox.deleteMany({});
  const { sendEmail } = require('../lib/mailer');

  const outcome = await sendEmail({ to: 'perm@example.test', subject: 'perm', purpose: 'reset', link: LINK });
  assert.equal(outcome.delivered, false);
  assert.equal(outcome.status, 'permanent');
  const record = await EmailOutbox.findOne({}).lean();
  assert.equal(record.status, 'permanent');
  assert.equal(record.nextAttemptAt, null);
  assert.ok(!record.lastError.includes('perm@example.test'));
});
