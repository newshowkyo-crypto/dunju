'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validate, loadEnv } = require('../config/env');

const BASE = {
  MONGO_URI: 'mongodb://127.0.0.1:27017/lumedrama_test_test',
  JWT_SECRET: 'unit-test-secret-0123456789',
  CLIENT_KEY: 'unit-client-key',
  ADMIN_KEY: 'unit-admin-key-0123456789',
};

function env(overrides) {
  return { ...BASE, ...overrides };
}

test('必填项缺失时逐项报错', () => {
  const result = validate(env({ MONGO_URI: '', JWT_SECRET: undefined, ADMIN_KEY: null }));
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((item) => item.includes('MONGO_URI')));
  assert.ok(result.errors.some((item) => item.includes('JWT_SECRET')));
  assert.ok(result.errors.some((item) => item.includes('ADMIN_KEY')));
});

test('开发/测试环境允许本机地址', () => {
  assert.equal(validate(env({ NODE_ENV: 'development', UPLOAD_BASE: 'http://127.0.0.1:81' })).ok, true);
  assert.equal(validate(env({ NODE_ENV: 'test', UPLOAD_BASE: 'http://localhost:81' })).ok, true);
});

test('非法 NODE_ENV（混用模式）被拒绝', () => {
  const result = validate(env({ NODE_ENV: 'staging' }));
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((item) => item.includes('NODE_ENV') && item.includes('混用')));
});

test('生产环境要求 HTTPS 公网 UPLOAD_BASE', () => {
  const site = { FRONTEND_URL: 'https://app.example.com', ADMIN_URL: 'https://admin.example.com' };
  const http = validate(env({ NODE_ENV: 'production', UPLOAD_BASE: 'http://cdn.example.com', ...site }));
  assert.equal(http.ok, false);
  assert.ok(http.errors.some((item) => item.includes('HTTPS')));

  const local = validate(env({ NODE_ENV: 'production', UPLOAD_BASE: 'https://127.0.0.1:81', ...site }));
  assert.equal(local.ok, false);
  assert.ok(local.errors.some((item) => item.includes('本机')));

  const ok = validate(env({
    NODE_ENV: 'production',
    UPLOAD_BASE: 'https://cdn.example.com',
    CREDENTIAL_MASTER_KEY: 'p1-master-key-0123456789abcdef0123',
    ...site,
  }));
  assert.equal(ok.ok, true);
});

test('P1 生产环境凭证中心主密钥失败关闭', () => {
  const site = { FRONTEND_URL: 'https://app.example.com', ADMIN_URL: 'https://admin.example.com' };
  const base = {
    NODE_ENV: 'production',
    UPLOAD_BASE: 'https://cdn.example.com',
    APP_DEPLOYMENT: 'public',
    ...site,
  };
  const missing = validate(env(base));
  assert.equal(missing.ok, false);
  assert.ok(missing.errors.some((item) => item.includes('CREDENTIAL_MASTER_KEY')));

  const placeholder = validate(env({ ...base, CREDENTIAL_MASTER_KEY: 'change-me' }));
  assert.equal(placeholder.ok, false);
  assert.ok(placeholder.errors.some((item) => item.includes('CREDENTIAL_MASTER_KEY')));

  const ok = validate(env({ ...base, CREDENTIAL_MASTER_KEY: 'p1-master-key-0123456789abcdef0123' }));
  assert.equal(ok.ok, true);
});

test('L93：未知 APP_DEPLOYMENT 被拒绝，公开/预发布身份可用', () => {
  const site = { FRONTEND_URL: 'https://app.example.com', ADMIN_URL: 'https://admin.example.com' };
  const bad = validate(env({ NODE_ENV: 'production', UPLOAD_BASE: 'https://cdn.example.com', APP_DEPLOYMENT: 'publik', ...site }));
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((item) => item.includes('APP_DEPLOYMENT')));
  for (const profile of ['local', 'development', 'public', 'public-staging']) {
      const result = validate(env({
        NODE_ENV: 'production',
        UPLOAD_BASE: 'https://cdn.example.com',
        CREDENTIAL_MASTER_KEY: 'p1-master-key-0123456789abcdef0123',
        APP_DEPLOYMENT: profile,
        ...site,
      }));
    assert.equal(result.ok, true, `${profile} 应为合法部署身份`);
  }
});

test('生产环境拒绝示例/占位与过短密钥', () => {
  const placeholder = validate(env({ NODE_ENV: 'production', JWT_SECRET: 'change-me' }));
  assert.equal(placeholder.ok, false);
  assert.ok(placeholder.errors.some((item) => item.includes('JWT_SECRET') && item.includes('占位')));

  const short = validate(env({ NODE_ENV: 'production', ADMIN_KEY: 'short' }));
  assert.equal(short.ok, false);
  assert.ok(short.errors.some((item) => item.includes('ADMIN_KEY') && item.includes('16')));

  const exampleClient = validate(env({ NODE_ENV: 'production', CLIENT_KEY: 'example' }));
  assert.equal(exampleClient.ok, false);
  assert.ok(exampleClient.errors.some((item) => item.includes('CLIENT_KEY')));
});

test('loadEnv 返回归一化配置，失败时抛出 ENV_CONFIG_INVALID', () => {
  const config = loadEnv(env({ PORT: '18101', JWT_EXPIRE: undefined }));
  assert.equal(config.NODE_ENV, 'development');
  assert.equal(config.PORT, 18101);
  assert.equal(config.JWT_EXPIRE, '24h');

  assert.throws(
    () => loadEnv(env({ MONGO_URI: '' })),
    (error) => error.code === 'ENV_CONFIG_INVALID' && /MONGO_URI/.test(error.message)
  );
});
