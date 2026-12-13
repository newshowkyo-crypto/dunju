const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loginDestination, passwordIssue } = require('../../frontend/lib/authFlow.js');

test('登录回跳保留原查询与锚点，去除地区前缀，避免跨站和登录循环', () => {
  const locales = ['en-US', 'zh-CN'];
  assert.equal(loginDestination('/zh-CN/my-list?tab=history#recent', locales), '/my-list?tab=history#recent');
  assert.equal(loginDestination('/shopping?plan=A'), '/shopping?plan=A');
  for (const path of ['https://example.test', '//example.test', '/\\test', '/login?redirect=/',
    '/en-US//example.test', '/zh-CN/verify-email?token=unused', '/reset-password', ['a', 'b']]) {
    assert.equal(loginDestination(path, locales), '/');
  }
});

test('注册和密码重置均按 UTF-8 字节检查上限', () => {
  assert.equal(passwordIssue('short'), 'auth.passwordMin');
  assert.equal(passwordIssue('字'.repeat(24)), '');
  assert.equal(passwordIssue('字'.repeat(25)), 'auth.passwordMax');
});
