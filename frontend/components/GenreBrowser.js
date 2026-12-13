import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useApp } from '../lib/store';
import { listCategory } from '../lib/api';
import { CrownIcon } from './MemberBadge';
import SeriesPage from './SeriesPage';

// 把分类名转成 URL slug：`都市情感` -> `都市情感-movies`
export function categorySlug(name) {
  return `${String(name).replace(/\s+/g, '-')}-movies`;
}

// 解析 slug：`All-movies` -> { activeKey:'All', categoryId:null }
// `都市情感-movies` / `都市情感-<24hex>-movies` -> { activeKey, categoryId }
export function parseGenreSlug(raw) {
  if (!raw) return { activeKey: 'All', categoryId: null };
  let slug = String(raw);
  if (slug === 'All-movies') return { activeKey: 'All', categoryId: null };

  // 结尾可能是 -<24位hex>（分类 _id）
  const idMatch = slug.match(/-([0-9a-f]{24})(?:-movies)?$/i);
  let categoryId = null;
  if (idMatch) {
    categoryId = idMatch[1];
    slug = slug.slice(0, idMatch.index);
  }
  if (slug.endsWith('-movies')) slug = slug.slice(0, -'-movies'.length);
  const activeKey = slug.replace(/-/g, ' ');
  return { activeKey, categoryId };
}

export default function GenreBrowser({ initialSlug }) {
  const { t, locale, mounted } = useApp();
  const router = useRouter();
  const [categories, setCategories] = useState(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const raw = initialSlug || router.query.s || 'All-movies';
  const slug = Array.isArray(raw) ? raw[0] : raw;
  const { activeKey, categoryId } = parseGenreSlug(slug);
  const memberOnly = router.query.member === '1';
  const all = activeKey === 'All' && !categoryId;
  const selected = categories?.find((c) => categoryId
    ? c._id === categoryId
    : c.name === activeKey || categorySlug(c.name) === slug);

  useEffect(() => {
    let alive = true;
    setFailed(false);
    listCategory(1, 100).then((res) => {
      if (!res?.status) throw new Error();
      if (alive) setCategories(res.data || []);
    }).catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [locale, retry]);

  const href = (category = 'All-movies', member = false) => {
    const query = { ...router.query };
    delete query.member;
    if (member) query.member = '1';
    if (initialSlug) query.slug = category;
    else query.s = category;
    return { pathname: router.pathname, query };
  };
  const title = memberOnly ? t('genres.memberOnly') : all ? t('genres.allSeries')
    : selected?.localized?.name || selected?.name || activeKey;
  return (
    <div className="series-page">
      <h1 className="series-page__title">{title}</h1>
      <nav className="series-toolbar" aria-label={t('genres.title')}>
        <Link href={href()} className="series-chip" aria-current={all && !memberOnly ? 'page' : undefined}>
          {t('common.all')}
        </Link>
        <Link href={href('All-movies', true)} className="series-chip series-chip--member"
          aria-current={memberOnly ? 'page' : undefined}>
          <CrownIcon className="series-chip__ico" />{t('genres.memberOnly')}
        </Link>
        {categories?.map((cat) => (
          <Link key={cat._id} href={href(categorySlug(cat.name))} prefetch={false} className="series-chip"
            aria-current={!memberOnly && !all && selected?._id === cat._id ? 'page' : undefined}>
            {cat.localized?.name || cat.name}
          </Link>
        ))}
      </nav>
      {failed && <div className="catalog-alert" role="alert">{t('content.loadFailed')}
        <button onClick={() => setRetry((n) => n + 1)}>{t('common.retry')}</button>
      </div>}
      {!mounted || !router.isReady || (!all && !categories) ? (!failed && <p role="status">{t('common.loading')}</p>)
        : !all && !selected ? <p className="series-page__empty">{t('genres.empty')}</p>
        : <SeriesPage categoryId={selected?._id} memberOnly={memberOnly} />}
    </div>
  );
}
