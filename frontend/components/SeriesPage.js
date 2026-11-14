import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { assetUrl, fetchGenreContent, fetchMediaCollectionPage, listCategory } from '../lib/api';
import { useApp } from '../lib/store';
import { categorySlug, parseGenreSlug } from './GenreBrowser';

// 复刻原版 /genres（series-page）：H1 + 分类工具条 + 三列海报网格。
// 与 /movie-genres/[slug]（旧版 mainDiv 布局）不是同一套，注意区分。

const PAGE_SIZE = 20;
// 线上实测：骨架固定 12 格（3 列 × 4 行），与分类下实际条数无关
const SKELETON_COUNT = 12;

// 原版内联皇冠图标（会员专属 chip / 会员角标共用）
function CrownIcon({ className }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294z" />
      <path d="M5 21h14" />
    </svg>
  );
}

export default function SeriesPage() {
  const router = useRouter();
  const { t } = useApp();

  const [categories, setCategories] = useState([]);
  const [movies, setMovies] = useState([]);
  const [loading, setLoading] = useState(false);
  const [activeKey, setActiveKey] = useState('All');
  const [categoryId, setCategoryId] = useState(null);
  const [memberOnly, setMemberOnly] = useState(false);
  // 线上实测：裸 /genres 永远停在骨架态，只有 ?s=xxx 才请求影片
  const [slugPresent, setSlugPresent] = useState(false);
  const lastFetchKey = useRef('');

  // 分类列表（chip 数据源）
  const loadCategories = useCallback(async () => {
    try {
      const res = await listCategory(1, PAGE_SIZE);
      setCategories((res && (res.data || res.items)) || []);
    } catch (e) {
      setCategories([]);
    }
  }, []);

  useEffect(() => {
    loadCategories();
  }, [loadCategories]);

  // 由 ?s= 推导当前选中项。会员专属不落 URL，故用 memberOnly 单独记
  useEffect(() => {
    if (!router.isReady) return;
    const raw = router.query.s ?? null;
    if (!raw) {
      setSlugPresent(false);
      setActiveKey('All');
      setCategoryId(null);
      setMemberOnly(false);
      return;
    }
    const parsed = parseGenreSlug(Array.isArray(raw) ? raw[0] : raw);
    setSlugPresent(true);
    setActiveKey(parsed.activeKey);
    setCategoryId(parsed.categoryId);
    setMemberOnly(false);
  }, [router.isReady, router.query.s]);

  // 影片列表
  useEffect(() => {
    if (!slugPresent) {
      setMovies([]);
      setLoading(false);
      return undefined;
    }
    const cat = categories.find((c) => c && c.name === activeKey);
    const finalId = categoryId || (cat && cat._id) || null;
    const key = memberOnly ? '__member__' : finalId || '__all__';
    if (key === lastFetchKey.current) return undefined;
    lastFetchKey.current = key;

    let alive = true;
    setLoading(true);
    const req =
      memberOnly || activeKey === 'All'
        ? fetchMediaCollectionPage('', 50)
        : fetchGenreContent(finalId);

    req
      .then((res) => {
        if (!alive) return;
        let list = Array.isArray(res) ? res : (res && (res.videos || res.data)) || [];
        if (memberOnly) list = list.filter((m) => m && m.vipUnlock);
        setMovies(list);
        setLoading(false);
      })
      .catch(() => {
        if (!alive) return;
        setMovies([]);
        setLoading(false);
      });
    return () => {
      alive = false;
      // reactStrictMode 下 effect 会「执行→清理→再执行」，不重置守卫会导致第二次被挡掉
      lastFetchKey.current = '';
    };
  }, [slugPresent, activeKey, categoryId, memberOnly, categories]);

  const ready = slugPresent && !loading;
  // 线上实测：会员专属时 H1 变为「会员专属」（即使当前选中分类是 All）
  const title = memberOnly ? t('genres.memberOnly') : activeKey === 'All' ? t('genres.allSeries') : activeKey;

  const goAll = () => {
    setSlugPresent(true);
    setActiveKey('All');
    setCategoryId(null);
    setMemberOnly(false);
    router.push('/genres?s=All-movies', undefined, { scroll: false });
  };

  const goMember = () => {
    setSlugPresent(true);
    setActiveKey('All');
    setCategoryId(null);
    setMemberOnly(true);
    // 线上实测：会员专属是纯前端筛选，不改变 URL
  };

  const goCategory = (cat) => {
    setSlugPresent(true);
    setActiveKey(cat.name);
    setCategoryId(cat._id);
    setMemberOnly(false);
    router.push(`/genres?s=${encodeURIComponent(categorySlug(cat.name))}`, undefined, { scroll: false });
  };

  return (
    <div className="series-page">
      <h1 className="series-page__title">{title}</h1>

      <div id="seriesToolbar" className="series-toolbar" role="toolbar" aria-label={t('genres.title')}>
        <button
          type="button"
          className={'series-chip' + (activeKey === 'All' && !memberOnly ? ' is-on' : '')}
          aria-pressed={activeKey === 'All' && !memberOnly}
          onClick={goAll}
        >
          {t('common.all')}
        </button>
        <button
          type="button"
          className={'series-chip series-chip--member' + (memberOnly ? ' is-on' : '')}
          aria-pressed={memberOnly}
          onClick={goMember}
        >
          <CrownIcon className="series-chip__ico" />
          {t('genres.memberOnly')}
        </button>
        {categories.map((cat) => (
          <button
            key={cat._id}
            type="button"
            className={'series-chip' + (activeKey === cat.name && !memberOnly ? ' is-on' : '')}
            aria-pressed={activeKey === cat.name && !memberOnly}
            onClick={() => goCategory(cat)}
          >
            {cat.name}
          </button>
        ))}
      </div>

      {ready && movies.length === 0 ? (
        <p className="series-page__empty">{t('genres.empty')}</p>
      ) : (
        <div className="series-pgrid" {...(ready ? {} : { 'aria-hidden': 'true' })}>
          {!ready
            ? Array.from({ length: SKELETON_COUNT }).map((_, i) => (
                <div key={i} className="series-tile series-tile--skeleton" />
              ))
            : movies.map((m) => (
                <div
                  key={m._id}
                  className={'series-tile' + (m.vipUnlock ? ' series-tile--member' : '')}
                  role="button"
                  tabIndex={0}
                  aria-label={m.name}
                  onClick={() => router.push(`/series/${m._id}`)}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={assetUrl(m.thumbnail)}
                    alt=""
                    className="series-tile__art"
                    loading="lazy"
                    decoding="async"
                    draggable={false}
                  />
                  {m.vipUnlock ? (
                    <div className="series-tile__top">
                      <span className="series-badge series-badge--member">
                      <CrownIcon className="series-badge__ico" />
                      {t('home.memberBadge')}
                      </span>
                    </div>
                  ) : null}
                </div>
              ))}
        </div>
      )}
    </div>
  );
}
