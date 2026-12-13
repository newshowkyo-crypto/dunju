// L41 契约测试：前端渲染前兜底净化（与服务端允许列表同向，防历史数据绕过写入端）
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sanitizeCmsHtmlClient } = require('../../frontend/lib/cmsSanitize');

test('client sanitizer: 危险元素整段移除', () => {
  const out = sanitizeCmsHtmlClient('<p>a</p><script>alert(1)</script><style>.x{}</style><p>b</p>');
  assert.equal(/script|style/i.test(out), false);
  assert.equal(out.includes('alert'), false);
  assert.match(out, /<p>a<\/p>/);
  assert.match(out, /<p>b<\/p>/);
});

test('client sanitizer: on* 事件属性剥离且保留标签文本', () => {
  const out = sanitizeCmsHtmlClient('<p onclick="x()">文本</p><a href="#" onmouseover="y()">链接</a>');
  assert.equal(/on[a-z]+=/i.test(out), false);
  assert.match(out, /文本/);
  assert.match(out, /链接/);
});

test('client sanitizer: javascript:/data: URL 属性清空', () => {
  const out = sanitizeCmsHtmlClient(
    '<a href="javascript:alert(2)">j</a><img src="data:image/png;base64,AAA" alt="d">'
  );
  assert.equal(out.toLowerCase().includes('javascript:'), false);
  assert.equal(out.includes('data:image'), false);
});

test('client sanitizer: 正常排版与 http(s)/mailto/站内链接保留', () => {
  const input =
    '<h2>t</h2><ul><li>一</li></ul><a href="https://e.com" target="_blank">x</a>' +
    '<a href="/cms?s=contact">y</a><a href="mailto:a@b.co">z</a>';
  const out = sanitizeCmsHtmlClient(input);
  assert.equal(out, input, '安全 HTML 应原样透传（不破坏格式）');
});

test('client sanitizer: 空值安全', () => {
  assert.equal(sanitizeCmsHtmlClient(null), '');
  assert.equal(sanitizeCmsHtmlClient(undefined), '');
});
