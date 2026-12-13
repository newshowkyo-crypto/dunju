'use strict';

/**
 * P1 后台凭证中心页面契约（产品化收口阶段二）。
 *
 * 验证菜单入口、分组/字段覆盖、操作按钮、敏感字段密码化、变更历史入口与脱敏展示；
 * 真实加解密与接口安全由 api/test/credential-center.test.js 和
 * tests/config/credential-contract.test.cjs 覆盖。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const page = read('admin/pages/credentials.js');
const layout = read('admin/components/Layout.js');
const catalog = require('../../api/lib/credential-catalog');

const REQUIRED_FIELDS = [
  'siteDomain',
  'apiUrl',
  'adminUrl',
  'smtpHost',
  'resendApiKey',
  'stripeSecretKey',
  'stripeWebhookSecret',
  's3Bucket',
  'r2AccountId',
  'doSpaceName',
  'cdnBase',
  'ffmpegPath',
  'ffprobePath',
  'transcodeWorkerUrl',
  'admobAppId',
  'attributionWebhook',
  'googleClientId',
  'appleClientId',
  'telegramBotToken',
  'whatsappPhoneNumber',
  'healthCheckUrl',
  'alertWebhook',
  'backupBucket',
  'vpsAddress',
  'sshHost',
  'registry',
  'composeProject',
  'reverseProxyHost',
];

test('P1 后台侧边菜单提供凭证中心入口', () => {
  assert.match(layout, /href:\s*'\/credentials'/, 'Layout 缺少 /credentials 菜单项');
  assert.match(layout, /labels\[href\.slice\(1\)\]/, '侧边菜单按路由读取多语言文案');
  const dictionary = read('admin/lib/i18n.js');
  assert.match(dictionary, /credentials:\s*'凭证中心'/);
  assert.match(dictionary, /credentials:\s*'Credentials'/);
});

test('P1 凭证中心覆盖十组供应商字段', () => {
  const groups = catalog.GROUPS.map((group) => group.id).sort();
  assert.deepEqual(groups, [
    'ads', 'notify', 'ops', 'payment', 'site', 'smtp', 'social', 'storage', 'transcode', 'vps',
  ]);
  for (const key of REQUIRED_FIELDS) {
    assert.ok([...catalog.FIELD_INDEX.values()].some((field) => field.key === key), `目录缺少字段 ${key}`);
  }
  // 页面按目录动态渲染字段行，并保留 key/敏感标记用于回读。
  assert.match(page, /group\.fields\.map\(\(field\)/, '页面应从目录动态渲染字段');
  assert.match(page, /\{field\.key\}/, '字段行应展示目录 key');
});

test('P1 凭证中心提供保存、测试、启用、停用、轮换、回滚与历史入口', () => {
  for (const label of ['保存草稿', '测试连接', '启用', '停用', '轮换', '历史']) {
    assert.ok(page.includes(label), `凭证中心缺少「${label}」操作`);
  }
  assert.match(page, /rollback/, '缺少回滚动作调用');
  assert.match(page, /aria-expanded=\{history\}.*setHistory\(!history\)/, '缺少历史展开按钮');
  assert.match(page, /<History target=\{field\}/, '字段编辑器未接入历史入口');
  assert.match(page, /disabled=\{busy \|\| !!value \|\| !tested\}/, '未测试版本不得启用');
  assert.match(page, /导出脱敏配置/, '缺少脱敏导出入口');
  assert.match(page, /导入配置/, '缺少部署配置导入入口');
  assert.match(page, /onChange=\{\(e\) => importConfig\(e.target.files/, '未接入配置文件导入');
  assert.match(page, /credentials\.sanitized\.json/, '导出文件名应明确为脱敏配置');
});

test('P1 敏感字段使用密码输入且不预填明文', () => {
  assert.match(page, /type=\{field\.secret \? 'password' : 'text'\}/, '敏感字段应渲染为 password，普通字段为 text');
  assert.doesNotMatch(page, /value=\{`[^`]*(sk_live|pk_live|BEGIN)[^`]*`\}/, '页面不得内嵌真实密钥示例');
  assert.ok(!page.includes('.env'), '页面不得读取或暴露 .env');
});

test('P1 列表只消费掩码/状态，不请求明文值', () => {
  assert.match(page, /tailMask/, '应展示 tailMask');
  assert.match(page, /lastTestResult/, '应展示最近测试结论');
  assert.match(page, /present/, '应展示是否已配置');
  assert.doesNotMatch(page, /\.value\b\s*\}/, '页面不得渲染 value 明文字段');
  assert.match(page, /\/api\/admin\/credentials/, '页面应调用受保护后台凭证路由');
});
