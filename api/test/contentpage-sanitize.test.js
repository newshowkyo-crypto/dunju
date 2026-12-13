'use strict';

/**
 * L41 CMS 富文本净化与政策版本化（隔离库集成回归）。
 *
 * 验收对应 PLAN.md「内容富文本……保留允许格式」/「政策内容版本化」/
 * 「用配置接入真实主体与客服地址」/「缺正式配置的预发布不出现假外链」。
 * - 读取端：retrieveContentPages 输出前按允许列表净化 description 与本地化正文；
 * - 联系方式：{{contactLines}} 仅在有正式 Setting.contactEmail 时注入 mailto，缺失整块移除；
 * - 政策版本：policyVersion / effectiveAt 随接口下发，地区语言按 x-locale/?locale 解析；
 * - 写入端：seed/init-db 落库前必须经过同一净化器（静态契约，防绕过）。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const express = require('express');
const mongoose = require('mongoose');
const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');

const API_DIR = path.resolve(__dirname, '..');
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l41_cms', 'CMS_SANITIZE_MONGO_URI');
const CLIENT_KEY = 'l41-client-key-0123456789';

const ContentPage = require('../models/ContentPage');
const Setting = require('../models/Setting');

let server;
let base;

async function startRouter() {
  const app = express();
  app.use(express.json());
  app.use('/api/client/contentpage', require('../routes/client/contentpage'));
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/client/contentpage`;
}

before(async () => {
  // L53：本测试自建 express router，不经 server.js 的 dotenv 加载，
  // middlewares/auth 读取的是进程 process.env.CLIENT_KEY；本文件请求头用的是上面的夹具常量，
  // 因此这里必须让进程 key 与之一致，否则本地/CI 裸跑 npm test 会因 key 不一致一律 401（V53-api-full）。
  process.env.CLIENT_KEY = CLIENT_KEY;
  await connectTestMongoose(MONGO_URI, { serverSelectionTimeoutMS: 10000 });
  await dropGuarded(mongoose.connection);
  await startRouter();
});

after(async () => {
  if (server) server.close();
  try {
    await dropGuarded(mongoose.connection);
  } catch {}
  await mongoose.disconnect();
});

function headers(extra = {}) {
  return { key: CLIENT_KEY, ...extra };
}

test('夹具：未配置 contactEmail 时Contact 页为占位符形态', async () => {
  await ContentPage.create({
    name: 'Contact',
    title: '联系我们',
    description: '<p>前言</p>{{contactLines}}<script>alert(1)</script><p>后记</p>',
    sortOrder: 0,
    isActive: true,
    policyVersion: 'v2.1',
    effectiveAt: new Date('2026-12-01T00:00:00.000Z'),
  });
  const res = await fetch(`${base}/retrieveContentPages`, { headers: headers() });
  assert.equal(res.status, 200);
  const body = await res.json();
  const page = body.data.find((p) => p.name === 'Contact');
  assert.ok(page, '应返回 Contact 页');
  // 净化：script 整体剥离
  assert.equal(/script/i.test(page.description), false);
  assert.match(page.description, /<p>前言<\/p>/);
  assert.match(page.description, /<p>后记<\/p>/);
  // fail-closed：无正式邮箱不得出现 mailto / 假占位符
  assert.equal(page.description.includes('mailto'), false);
  assert.equal(page.description.includes('contactLines'), false);
  // 政策版本字段随接口透传
  assert.equal(page.policyVersion, 'v2.1');
  assert.ok(page.effectiveAt, 'effectiveAt 应下发');
});

test('配置 contactEmail 后注入 mailto；缺失时不留假链接', async () => {
  await Setting.create({ contactEmail: 'support@real.example' });
  let res = await fetch(`${base}/retrieveContentPages`, { headers: headers() });
  let page = (await res.json()).data.find((p) => p.name === 'Contact');
  assert.match(page.description, /href="mailto:support@real\.example"/);

  await Setting.deleteMany({});
  res = await fetch(`${base}/retrieveContentPages`, { headers: headers() });
  page = (await res.json()).data.find((p) => p.name === 'Contact');
  assert.equal(page.description.includes('mailto'), false);
  assert.equal(page.description.includes('yourcompany.com'), false);
});

test('地区语言：x-locale=en-US 命中英文净化后的正文', async () => {
  await ContentPage.create({
    name: 'Disclaimer',
    title: '内容与年龄声明',
    titleLocalized: { 'en-US': 'Disclaimer EN' },
    descriptionLocalized: {
      'zh-CN': '<p>中文 <strong>加粗</strong></p>',
      'en-US': '<p>English <em>em</em></p><script>alert(2)</script>',
    },
    sortOrder: 1,
    isActive: true,
  });
  const res = await fetch(`${base}/retrieveContentPages`, {
    headers: headers({ 'x-locale': 'en-US' }),
  });
  const page = (await res.json()).data.find((p) => p.name === 'Disclaimer');
  assert.equal(page.localized.title, 'Disclaimer EN');
  assert.match(page.localized.description, /<em>em<\/em>/);
  assert.equal(page.localized.description.includes('script'), false);
});

test('写入端静态契约：seed 与 init-db 落库前引用统一净化器', () => {
  for (const rel of ['scripts/seed.js', 'scripts/init-db.js']) {
    const src = fs.readFileSync(path.join(API_DIR, rel), 'utf8');
    assert.match(src, /cms-sanitizer/, `${rel} 应引用 api/services/cms-sanitizer`);
    assert.match(
      src,
      /sanitizeCmsHtml|sanitizeContentPageFields|resolveContactPlaceholders/,
      `${rel} 应实际调用净化函数`
    );
  }
});
