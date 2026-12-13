export function slugify(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export function findPage(list, slug) {
  return list.find((page) => slugify(page.name) === slug) || null;
}

export function isArticle(page) {
  return slugify(page.name).startsWith('fandom-');
}

export function isHelp(page) {
  const slug = slugify(page.name);
  return slug && !isArticle(page) && !['privacy-policy', 'terms-of-service'].includes(slug);
}

export function contentHref(page) {
  const slug = slugify(page.name);
  return isArticle(page) ? '/fandom/' + slug.slice(7) : '/content/' + slug;
}
