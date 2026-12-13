// L41：CMS 富文本允许列表净化（服务端唯一权威实现）
// 背景：frontend/components/CmsPage.js 以 dangerouslySetInnerHTML 渲染后台维护的
// ContentPage.description（含 descriptionLocalized），写入路径为 api/scripts/init-db.js
// 与 seed.js 的静态文案。原链路无净化，恶意/误粘贴的 <script>、on* 事件、javascript:
// 链接会随接口下发并在浏览器执行。
//
// 口径（PLAN.md「内容富文本……保留允许格式」）：
// - 仅保留排版/媒体类标签：标题、段落、列表、强调、链接、图片、引用、换行与分隔线。
// - script/style/iframe/object/embed/form 等整体剥离（含内容）；其余未知标签剥壳保留文本，
//   避免清洗后用户可见内容整段消失。
// - on* 事件属性与 style 表达式一律剥离；href/src 仅允许 http(s)/mailto/tel 与站内相对路径，
//   协议相对地址（//host）按外链处理并禁止，data: 图片源禁止。
// - 写入与读取两端共用本模块：写入端在落库前净化，读取端（retrieveContentPages 与前端
//   CmsPage 渲染）再净化一次，防止绕过写入端的历史数据/导入数据。

const sanitizeHtml = require('sanitize-html');

const ALLOWED_TAGS = [
  'p', 'br', 'hr',
  'strong', 'b', 'em', 'i', 'u', 's',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li',
  'a', 'img', 'blockquote', 'span', 'div',
];

const ALLOWED_ATTRIBUTES = {
  '*': ['class'],
  a: ['href', 'target', 'rel', 'title'],
  img: ['src', 'alt', 'width', 'height'],
};

const SANITIZE_OPTIONS = {
  allowedTags: ALLOWED_TAGS,
  allowedAttributes: ALLOWED_ATTRIBUTES,
  allowedSchemes: ['http', 'https', 'mailto', 'tel'],
  // 协议相对地址（//host/path）不作为可信外链保留
  allowProtocolRelative: false,
  // 非允许标签剥壳保留文本；script/style/textarea/option 等内容型标签整体丢弃
  disallowedTagsMode: 'discard',
  selfClosing: ['img', 'br', 'hr'],
  // target=_blank 强制补 rel=noopener noreferrer（sanitize-html 内建行为，显式声明便于审计）
  transformTags: {
    a: (tagName, attribs) => {
      const attrs = { ...attribs };
      if (String(attrs.target || '').toLowerCase() === '_blank') {
        const rel = String(attrs.rel || '');
        const parts = rel.split(/\s+/).filter(Boolean);
        for (const token of ['noopener', 'noreferrer']) {
          if (!parts.includes(token)) parts.push(token);
        }
        attrs.rel = parts.join(' ');
      }
      return { tagName, attribs: attrs };
    },
  },
};

function sanitizeCmsHtml(html) {
  if (html === null || html === undefined) return '';
  if (typeof html !== 'string') return '';
  return sanitizeHtml(html, SANITIZE_OPTIONS);
}

// 净化单个内容页的富文本字段；title/name/icon 等非富文本字段原样透传。
// descriptionLocalized 可能是 mongoose Map 或普通对象（lean() 后为 Map-like）。
function sanitizeContentPageFields(fields = {}) {
  const out = { ...fields };
  out.description = sanitizeCmsHtml(out.description);
  if (out.descriptionLocalized && typeof out.descriptionLocalized === 'object') {
    const localized = {};
    for (const [lang, value] of Object.entries(out.descriptionLocalized)) {
      localized[lang] = sanitizeCmsHtml(value);
    }
    out.descriptionLocalized = localized;
  }
  return out;
}

// 联系方式占位符（L41）：CMS 文案统一写 {{contactLines}} / {{contactEmail}}，
// 读取时用 Setting.contactEmail 注入；缺正式配置时整块移除，保证预发布环境
// 不出现假邮箱/假链接（inputs.example.json 的 owners.support 等即为未配置状态）。
function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function resolveContactPlaceholders(html, email) {
  const raw = typeof html === 'string' ? html : '';
  const valid = typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
    ? email.trim()
    : '';

  let out = raw;
  if (valid) {
    const safe = escapeHtml(valid);
    out = out.replace(/\{\{contactLines\}\}/g, `<p>联系邮箱：<a href="mailto:${safe}">${safe}</a></p>`);
    out = out.replace(/\{\{contactEmail\}\}/g, safe);
  } else {
    // 缺配置：先删整块 contactLines，再删仅含 contactEmail 占位符的段落（含纯文本行）
    out = out.replace(/\{\{contactLines\}\}/g, '');
    out = out.replace(/<p[^>]*>\s*\{\{contactEmail\}\}\s*<\/p>/gi, '');
    out = out.replace(/^\s*\{\{contactEmail\}\}\s*$/gim, '');
  }
  // 兜底：任何残留占位符一律清除，避免原样进入页面
  out = out.replace(/\{\{contactLines\}\}|\{\{contactEmail\}\}/g, '');
  return sanitizeCmsHtml(out);
}

module.exports = {
  ALLOWED_TAGS,
  ALLOWED_ATTRIBUTES,
  sanitizeCmsHtml,
  sanitizeContentPageFields,
  resolveContactPlaceholders,
};
