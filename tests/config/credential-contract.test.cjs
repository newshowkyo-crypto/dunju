'use strict';

/**
 * P1 凭证中心安全契约（产品化收口阶段二）。
 *
 * 覆盖：AES-256-GCM 加密仓、模型序列化脱敏、后台路由受管理员保护、
 * GET/列表不返回明文或密文包、生产主密钥失败关闭、后台页面与目录一致。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const vault = require('../../api/lib/credential-vault');
const catalog = require('../../api/lib/credential-catalog');

const MASTER_KEY = 'p1-contract-master-key-0123456789abcdef';

test('P1 加密仓 AES-256-GCM 加解密与 AAD 绑定', () => {
  const bundle = vault.encrypt('sk_live_contract_value', 'payment:stripeSecretKey', MASTER_KEY);
  assert.equal(bundle.v, vault.KEY_VERSION);
  assert.ok(bundle.iv && bundle.tag && bundle.data, '必须分开存储 IV、认证标签与密文');
  assert.notEqual(bundle.data, 'sk_live_contract_value', '不得保存明文');

  const aad = vault.decrypt(bundle, 'payment:stripeSecretKey', MASTER_KEY);
  assert.equal(aad, 'sk_live_contract_value');

  // AAD 变更必须解密失败，防止密文被挪用到其它字段。
  assert.throws(
    () => vault.decrypt(bundle, 'payment:otherKey', MASTER_KEY),
    /Unsupported state|unable to authenticate|auth/i
  );

  // 主密钥长度不足直接失败关闭。
  assert.throws(
    () => vault.encrypt('x', 'payment:key', 'short'),
    (err) => err.code === 'CREDENTIAL_MASTER_KEY_MISSING'
  );
});

test('P1 尾部掩码不还原完整值', () => {
  assert.equal(vault.mask('sk_live_ABCDEF', true), '••••CDEF');
  assert.doesNotMatch(vault.mask('sk_live_ABCDEF', true), /sk_live/);
  assert.equal(vault.mask('abc', true), '••••');
  assert.equal(vault.mask('https://cdn.example.com/path', false), 'http••••path');
});

test('P1 模型序列化剔除密文包，列表只保留元数据', () => {
  const Credential = require('../../api/models/Credential');
  const History = require('../../api/models/CredentialHistory');
  const record = new Credential({
    provider: 'payment',
    key: 'stripeSecretKey',
    label: 'Stripe Secret Key',
    secret: true,
    value: vault.encrypt('sk_live_model_value', 'payment:stripeSecretKey', MASTER_KEY),
    tailMask: '••••CDEF',
    status: 'active',
    version: 3,
  });
  const json = record.toJSON();
  assert.equal(json.value, undefined, 'toJSON 必须删除 value');
  assert.equal(json.__v, undefined);
  assert.equal(json.tailMask, '••••CDEF');
  assert.equal(json.version, 3);

  const history = new History({
    provider: 'payment',
    key: 'stripeSecretKey',
    version: 2,
    action: 'rotate',
    valueSnapshot: vault.encrypt('old', 'payment:stripeSecretKey', MASTER_KEY),
    tailMask: '••••WXYZ',
  }).toJSON();
  assert.equal(history.valueSnapshot, undefined, '历史快照不得经 toJSON 泄露');
  assert.equal(history.tailMask, '••••WXYZ');
});

test('P1 后台凭证路由全程要求管理员会话且无明文回传路径', () => {
  const route = read('api/routes/credentials.js');
  assert.match(route, /router\.use\(adminAuth\)/, '凭证路由必须统一挂载 adminAuth');
  assert.match(route, /center\.listGrouped/, 'GET 应使用只含掩码的 listGrouped');
  assert.doesNotMatch(route, /res\.json\(\s*record/, '路由不得直接回传模型实例');
  assert.match(route, /status\s*:\s*false/, '错误响应需稳定结构');

  const service = read('api/services/credential-center.js');
  assert.match(service, /value:\s*undefined/, '列表投影必须显式剔除 value');
  assert.match(service, /lastTestResult\s*!==\s*'ok'/, '启用前必须要求最近测试通过');
  assert.match(service, /CREDENTIAL_EMPTY_VALUE_REJECTED/, '空值覆盖必须被拒绝');
  assert.match(service, /action:\s*'rollback'/, '回滚必须写入审计历史');
});

test('P1 生产环境缺少凭证主密钥失败关闭', () => {
  const { validate } = require('../../api/config/env');
  const base = {
    MONGO_URI: 'mongodb://127.0.0.1:27017/lumedrama_test_credentials',
    JWT_SECRET: 'unit-test-secret-0123456789',
    CLIENT_KEY: 'unit-client-key',
    ADMIN_KEY: 'unit-admin-key-0123456789',
    NODE_ENV: 'production',
    UPLOAD_BASE: 'https://cdn.example.com',
    FRONTEND_URL: 'https://app.example.com',
    ADMIN_URL: 'https://admin.example.com',
  };
  const missing = validate(base);
  assert.equal(missing.ok, false);
  assert.ok(missing.errors.some((item) => item.includes('CREDENTIAL_MASTER_KEY')));
  assert.equal(validate({ ...base, CREDENTIAL_MASTER_KEY: 'x'.repeat(32) }).ok, true);
});

test('P1 启用前策略校验密钥前缀与占位值', () => {
  const { assertEnablePolicy } = require('../../api/lib/credential-policy');
  const field = catalog.FIELD_INDEX.get('payment.stripeSecretKey');
  assert.equal(assertEnablePolicy({ provider: 'payment', key: 'stripeSecretKey', value: 'sk_test_ABC123', field }).ok, true);
  const bad = assertEnablePolicy({ provider: 'payment', key: 'stripeSecretKey', value: 'not-a-stripe-key', field });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((item) => item.includes('前缀')));

  const telegram = catalog.FIELD_INDEX.get('notify.telegramBotToken');
  assert.equal(assertEnablePolicy({ provider: 'notify', key: 'telegramBotToken', value: '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw', field: telegram }).ok, true);
  assert.equal(assertEnablePolicy({ provider: 'notify', key: 'telegramBotToken', value: 'change-me', field: telegram }).ok, false);

  const site = catalog.FIELD_INDEX.get('site.siteDomain');
  assert.equal(assertEnablePolicy({ provider: 'site', key: 'siteDomain', value: 'https://app.example.com', field: site }).ok, true);
});

test('P1 凭证目录覆盖部署要求的十类外部输入', () => {
  const groupIds = catalog.GROUPS.map((group) => group.id);
  assert.deepEqual(groupIds, [
    'site', 'smtp', 'payment', 'storage', 'transcode', 'ads', 'social', 'notify', 'ops', 'vps',
  ]);
  for (const field of catalog.FIELD_INDEX.values()) {
    assert.ok(field.label, `${field.group}.${field.key} 缺少表单标签`);
    // 基础策略与供应商语义探针（stripe/resend/telegram 由 api/services/credential-center.js 分发）
    assert.ok(
      ['none', 'format', 'tcp', 'http', 'stripe', 'resend', 'telegram'].includes(field.tester),
      `${field.group}.${field.key} 测试策略非法`
    );
    if (field.tester === 'format') assert.ok(field.pattern, `${field.group}.${field.key} 格式测试缺少 pattern`);
    if (field.tester === 'tcp') assert.ok(field.portKey || field.port, `${field.group}.${field.key} TCP 测试缺少端口来源`);
    if (field.tester === 'http') assert.ok(field.urlPrefix || field.allowValueAsUrl, `${field.group}.${field.key} HTTP 测试缺少 URL 来源`);
  }
});
