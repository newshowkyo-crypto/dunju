// L41 契约测试（TDD RED 先行）：CMS 富文本允许列表净化
// 覆盖 PLAN.md「内容富文本……保留允许格式」与验收「富文本安全且格式保留」。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  sanitizeCmsHtml,
  sanitizeContentPageFields,
  ALLOWED_TAGS,
} = require('../../api/services/cms-sanitizer');

test('cms sanitizer: 允许的富文本格式被保留', () => {
  const input =
    '<h2>标题</h2><p>正文 <strong>加粗</strong> <em>斜体</em> <a href="https://example.com" target="_blank">链接</a></p>' +
    '<ul><li>条目一</li><li>条目二</li></ul>' +
    '<img src="https://cdn.example.com/pic.png" alt="图" width="100" height="50">';
  const out = sanitizeCmsHtml(input);
  assert.match(out, /<h2>标题<\/h2>/);
  assert.match(out, /<strong>加粗<\/strong>/);
  assert.match(out, /<em>斜体<\/em>/);
  assert.match(out, /<ul>\s*<li>条目一<\/li>\s*<li>条目二<\/li>\s*<\/ul>/);
  assert.match(out, /href="https:\/\/example\.com"/);
  assert.match(out, /src="https:\/\/cdn\.example\.com\/pic\.png"/);
  assert.match(out, /alt="图"/);
});

test('cms sanitizer: script 与危险标签整体剥离（含内容）', () => {
  const out = sanitizeCmsHtml('<p>a</p><script>alert(1)</script><p>b</p>');
  assert.equal(out.includes('script'), false);
  assert.equal(out.includes('alert'), false);
  assert.match(out, /<p>a<\/p>/);
  assert.match(out, /<p>b<\/p>/);

  const out2 = sanitizeCmsHtml('<p>x</p><iframe src="https://evil.example"></iframe><object data="x"></object><embed src="y">');
  assert.equal(/iframe|object|embed/.test(out2), false);
  assert.match(out2, /<p>x<\/p>/);
});

test('cms sanitizer: on* 事件属性与 javascript: 协议被剥离', () => {
  const out = sanitizeCmsHtml(
    '<p onclick="steal()">文本</p><a href="javascript:alert(2)" onmouseover="x()">点我</a>'
  );
  assert.equal(out.includes('onclick'), false);
  assert.equal(out.includes('onmouseover'), false);
  assert.equal(out.toLowerCase().includes('javascript:'), false);
  assert.match(out, /文本/);
  assert.match(out, /点我/);
});

test('cms sanitizer: 非允许标签剥壳但保留可见文本', () => {
  const out = sanitizeCmsHtml('<section><font color="red">保留我</font></section>');
  assert.match(out, /保留我/);
  assert.equal(out.includes('section'), false);
  assert.equal(out.includes('font'), false);
});

test('cms sanitizer: img 仅允许 http(s) 源，data: 与相对协议被剥离', () => {
  const out = sanitizeCmsHtml(
    '<img src="data:image/png;base64,AAAA" alt="d"><img src="//evil.example/x.png" alt="e"><img src="/uploads/local.png" alt="l">'
  );
  assert.equal(out.includes('data:image'), false);
  assert.equal(out.includes('evil.example'), false);
  assert.match(out, /src="\/uploads\/local\.png"/);
});

test('cms sanitizer: 空值安全返回空串', () => {
  assert.equal(sanitizeCmsHtml(null), '');
  assert.equal(sanitizeCmsHtml(undefined), '');
  assert.equal(sanitizeCmsHtml(''), '');
});

test('cms sanitizer: 白名单不含脚本类标签', () => {
  for (const bad of ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input']) {
    assert.equal(ALLOWED_TAGS.includes(bad), false, `${bad} 不应在白名单中`);
  }
});

test('cms sanitizer: sanitizeContentPageFields 只净化 description 系字段', () => {
  const fields = {
    name: 'terms_of_service',
    title: '服务条款',
    description: '<p>正文</p><script>alert(3)</script>',
    descriptionLocalized: {
      en: '<p>Body</p><script>alert(4)</script>',
      'zh-Hant': '<p>正文</p><a href="javascript:x()">y</a>',
    },
  };
  const out = sanitizeContentPageFields(fields);
  assert.equal(out.name, fields.name);
  assert.equal(out.title, fields.title);
  assert.match(out.description, /<p>正文<\/p>/);
  assert.equal(out.description.includes('script'), false);
  assert.equal(out.descriptionLocalized.en.includes('script'), false);
  assert.equal(out.descriptionLocalized['zh-Hant'].toLowerCase().includes('javascript:'), false);
  // 不修改入参
  assert.match(fields.description, /script/);
});

// L41 追加：联系方式占位符 fail-closed（缺正式配置不得渲染假邮箱）
test('cms sanitizer: contactLines 在有正式邮箱时注入 mailto，缺失时整块移除', () => {
  const { resolveContactPlaceholders } = require('../../api/services/cms-sanitizer');
  const withEmail = resolveContactPlaceholders('<p>前言</p>{{contactLines}}<p>后记</p>', 'support@real.example');
  assert.match(withEmail, /<a href="mailto:support@real\.example">support@real\.example<\/a>/);
  assert.match(withEmail, /<p>前言<\/p>/);
  assert.match(withEmail, /<p>后记<\/p>/);

  const without = resolveContactPlaceholders('<p>前言</p>{{contactLines}}<p>后记</p>', '');
  assert.equal(without.includes('mailto'), false);
  assert.equal(without.includes('contactLines'), false);
  assert.match(without, /<p>前言<\/p>/);
  assert.match(without, /<p>后记<\/p>/);
});

test('cms sanitizer: 遗留 {{contactEmail}} 同样按有无配置替换/清除', () => {
  const { resolveContactPlaceholders } = require('../../api/services/cms-sanitizer');
  assert.match(resolveContactPlaceholders('<p>邮件：{{contactEmail}}</p>', 'a@b.co'), /a@b\.co/);
  const none = resolveContactPlaceholders('<p>邮件：{{contactEmail}}</p>', null);
  assert.equal(none.includes('{{contactEmail}}'), false);
});
