// 复刻原版模块 7646：内容页（CMS）辅助函数

export function slugify(v) {
  return String(v || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

export function findPage(list, slug) {
  if (!slug || !list?.length) return null;
  const n = String(slug).toLowerCase();
  return (
    list.find(
      (p) =>
        slugify(p.name) === n ||
        String(p.name || '').toLowerCase().replace('_', '-') === n
    ) || null
  );
}

export function contentHref(page) {
  return `/content/${slugify(page?.name)}`;
}

export default { slugify, findPage, contentHref };
