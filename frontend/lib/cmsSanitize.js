// L41：CmsPage 渲染前兜底净化（前端第二层）。
// 权威净化在服务端 api/services/cms-sanitizer.js（允许列表 + 写入/读取双端）；
// 本模块只服务 dangerouslySetInnerHTML 前的最后一道防线，防止历史数据或导入数据
// 绕过写入端直接进入页面。保持与服务端同向：危险元素整段移除、on* 事件剥离、
// javascript:/data: URL 清空；正常排版标签与 http(s)/mailto/站内链接原样透传。

const DANGEROUS_BLOCK =
  /<(script|style|iframe|object|embed|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const DANGEROUS_SELF = /<(iframe|object|embed|noscript)\b[^>]*\/?>(?![\s\S]*?<\/\1\s*>)/gi;
const EVENT_ATTR = /\son[a-z]+\s*=\s*"[^"]*"/gi;
const EVENT_ATTR_SINGLE = /\son[a-z]+\s*=\s*'[^']*'/gi;
const BAD_URL_DOUBLE = /(href|src)\s*=\s*"(javascript|vbscript|data):[^"]*"/gi;
const BAD_URL_SINGLE = /(href|src)\s*=\s*'(javascript|vbscript|data):[^']*'/gi;

export function sanitizeCmsHtmlClient(html) {
  if (html === null || html === undefined) return '';
  if (typeof html !== 'string') return '';
  let out = html;
  // 自闭合/单行危险标签先清一次，再清成对标签（含内容）
  out = out.replace(DANGEROUS_SELF, '');
  out = out.replace(DANGEROUS_BLOCK, '');
  out = out.replace(EVENT_ATTR, '');
  out = out.replace(EVENT_ATTR_SINGLE, '');
  out = out.replace(BAD_URL_DOUBLE, '$1=""');
  out = out.replace(BAD_URL_SINGLE, "$1=''");
  return out;
}
