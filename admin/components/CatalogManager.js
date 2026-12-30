import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import Layout from './Layout';
import TablerIcon from './TablerIcon';
import Table from './Table';
import Pagination from './Pagination';
import Modal from './Modal';
import Switch from './Switch';
import { api, API_BASE_URL } from '../lib/api';
import { i18n, uiText, operatorLocale } from '../lib/i18n';
import useLang from '../lib/useLang';
import { LOCALE_TAGS, LOCALE_LABELS, DEFAULT_LOCALE } from '../lib/locales';

function BannerPreview({ image, label, onError }) {
  const [failed, setFailed] = useState(false);
  const src = /^https?:\/\//i.test(image) ? image : API_BASE_URL + image;
  return failed || !image ? <span className="catalog-missing">{label}</span>
    : <img src={src} alt="" className="catalog-image" loading="lazy" onError={() => { setFailed(true); onError?.(); }} />;
}

function Translations({ draft, set, base, tr }) {
  const [locale, setLocale] = useState(base === 'en-US' ? 'zh-CN' : 'en-US');
  const [preview, setPreview] = useState(null);
  const value = draft.nameLocalized[locale] || '';
  const id = draft._id;
  useEffect(() => {
    if (!id) return;
    let stale = false;
    setPreview(null);
    api.get('/api/admin/category/previewLocalized?categoryId=' + id + '&locale=' + locale)
      .then((res) => { if (!stale) setPreview(res.data?.fields?.name || false); })
      .catch(() => { if (!stale) setPreview(false); });
    return () => { stale = true; };
  }, [id, locale]);
  return <>
    <label>{tr('默认名称', 'Default name')} · {LOCALE_LABELS[base] || base}
      <input name="name" required autoFocus dir="auto" value={draft.name} onChange={(e) => set('name', e.target.value)} />
    </label>
    <label>{tr('翻译语言', 'Translation language')}
      <select value={locale} onChange={(e) => setLocale(e.target.value)}>
        {LOCALE_TAGS.filter((v) => v !== base).map((v) =>
          <option key={v} value={v}>{LOCALE_LABELS[v]}{draft.nameLocalized[v]?.trim() ? ' ✓' : ''}</option>)}
      </select>
    </label>
    <label>{tr('译名', 'Translated name')} · {locale}
      <input name="translated" dir="auto" lang={locale} value={value}
        onChange={(e) => set('nameLocalized', { ...draft.nameLocalized, [locale]: e.target.value })} />
    </label>
    {id && <div className="plan-preview" role="status">
      {preview === false ? tr('当前译名预览失败', 'Preview unavailable') : preview ?
        <><span>{preview.source === 'exact' ? tr('已保存', 'Saved') : tr('当前回退显示', 'Current fallback')}</span>
          <strong dir="auto">{preview.value}</strong></> : tr('正在读取…', 'Loading…')}
    </div>}
  </>;
}

export default function CatalogManager({ banner = false }) {
  const [lang, setLang] = useLang('zh');
  const t = i18n[lang];
  const tr = (zh, en) => uiText(lang, zh, en);
  const title = banner ? t.sidebar.banner : t.sidebar.filmCategory;
  const add = banner ? tr('新增横幅', 'Add banner') : t.film.addFilmCategory;
  const [list, setList] = useState(null);
  const [failed, setFailed] = useState(false);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [revision, setRevision] = useState(0);
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const lock = useRef(false);
  const base = list?.defaultLocale || DEFAULT_LOCALE;
  const missing = tr('图片无法显示，请更换', 'Image unavailable. Replace it.');
  const inUse = tr('请先在影片列表将关联影片移至其他分类。', 'Move linked titles to another category first.');
  const refresh = useCallback(() => { setNotice(''); setRevision((v) => v + 1); }, []);

  useEffect(() => {
    let stale = false;
    setFailed(false);
    setList(null);
    api.get(banner ? '/api/admin/banner/getBanner'
      : '/api/admin/category/fetchCategory?start=' + page + '&limit=' + size).then((res) => {
      if (stale) return;
      if (!res.status || !Array.isArray(res.data)) throw Error();
      const total = banner ? res.data.length : res.total;
      const last = Math.max(1, Math.ceil(total / size));
      if (page > last) { setPage(last); return; }
      setList({ total, defaultLocale: res.defaultLocale, rows: banner ? res.data.slice((page - 1) * size, page * size) : res.data });
    }).catch(() => { if (!stale) setFailed(true); });
    return () => { stale = true; };
  }, [banner, page, size, revision]);

  const open = (mode, row = {}) => {
    setError('');
    setNotice('');
    const initial = { name: '', nameLocalized: {}, image: '', isActive: true, ...row };
    setDraft({ ...initial, initial, mode });
  };
  const set = (key, value) => {
    setError('');
    setDraft((old) => ({ ...old, [key]: value }));
  };
  const upload = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const data = new FormData();
      data.append('folderStructure', 'LumeDrama/admin/banner');
      data.append('keyName', file.name);
      data.append('content', file);
      const result = await api.upload('/api/admin/file/upload-file', data);
      if (!result.status || !result.url) throw Error();
      setDraft((old) => ({ ...old, image: result.url, broken: false }));
    } catch {
      setError(tr('上传失败，原图未变。请重新选择有效图片。', 'Upload failed. Previous image kept. Choose a valid image.'));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const removing = draft?.mode === 'remove';
  const blocked = removing && !banner && draft.totalMovies > 0;
  const toggle = draft?.mode === 'toggle';
  const action = removing ? t.common.delete : toggle
    ? (draft.isActive ? tr('停用', 'Disable') : t.common.active)
    : !draft?._id ? add : banner ? tr('编辑横幅', 'Edit banner') : t.film.editFilmCategory;
  const save = async (event) => {
    event.preventDefault();
    if (lock.current || blocked) return;
    const id = draft._id;
    const active = toggle ? !draft.isActive : draft.isActive;
    const statusChanged = !id || active !== draft.initial.isActive;
    const nameChanged = !banner && (!id || draft.name.trim() !== draft.initial.name);
    const nameLocalizedPatch = {};
    if (!banner && id && !removing && !toggle) {
      for (const locale of LOCALE_TAGS) {
        if (locale === base) continue;
        const value = draft.nameLocalized[locale]?.trim() || '';
        if (value !== (draft.initial.nameLocalized[locale]?.trim() || '')) nameLocalizedPatch[locale] = value;
      }
    }
    const translationsChanged = Object.keys(nameLocalizedPatch).length > 0;
    const contentChanged = !removing && !toggle && (banner
      ? draft.image !== draft.initial.image
      : nameChanged || translationsChanged);
    if (!removing && !toggle) {
      if (!statusChanged && !contentChanged) {
        setDraft(null);
        refresh();
        return;
      }
      if (!banner && !draft.name.trim()) return setError(t.film.pleaseEnterName);
      if (banner && (!draft.image || draft.broken)) return setError(tr('请上传有效图片', 'Choose a valid image'));
    }
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      let res;
      if (removing) {
        res = await api.del(banner ? '/api/admin/banner/deleteBanner?bannerId=' + id : '/api/admin/category/deleteCategory?categoryId=' + id);
      } else if (banner) {
        const body = {};
        if (statusChanged) body.isActive = active;
        if (contentChanged) body.image = draft.image;
        res = id ? await api.patch('/api/admin/banner/updateBanner?bannerId=' + id, body)
          : await api.post('/api/admin/banner/createBanner', body);
      } else if (!contentChanged) {
        res = await api.put('/api/admin/category/modifyActiveState/' + id, { isActive: active });
      } else {
        const name = draft.name.trim();
        const body = nameChanged ? { name } : {};
        if (!id) body.nameLocalized = { ...draft.nameLocalized, [base]: name };
        if (translationsChanged) body.nameLocalizedPatch = nameLocalizedPatch;
        if (statusChanged) body.isActive = active;
        res = id ? await api.put('/api/admin/category/updateCategory?categoryId=' + id, body)
          : await api.post('/api/admin/category/createCategory', body);
      }
      if (res.code === 'CATEGORY_IN_USE') return setError(inUse);
      if (!res.status) throw Error();
      if (!removing) {
        if (!res.data || (statusChanged && res.data.isActive !== active)) throw Error();
        if (contentChanged && banner && res.data.image !== draft.image) throw Error();
        if (contentChanged && nameChanged && res.data.name !== draft.name.trim()) throw Error();
        if (Object.entries(nameLocalizedPatch).some(([key, value]) => (res.data.nameLocalized?.[key] ?? '') !== value)) throw Error();
      }
      setNotice(removing ? tr('已删除', 'Deleted') : tr('已保存', 'Saved'));
      setDraft(null);
      if (!id) setPage(1);
      setRevision((v) => v + 1);
    } catch {
      setError(tr('操作结果未确认。请关闭后刷新列表核对。', 'Could not confirm. Close and refresh to verify.'));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  const identifier = (row) => banner ? '#' + row._id.slice(-6) : row.name;
  const preview = (row) => <BannerPreview key={row.image} image={row.image} label={missing} />;
  const columns = [
    ...(banner ? [
      { Header: t.banner.image, Cell: ({ row }) => preview(row) },
      { Header: 'ID', Cell: ({ row }) => identifier(row) },
    ] : [
      { Header: t.film.categoryName, Cell: ({ row }) =>
        <div><strong dir="auto">{row.name}</strong><small className="catalog-code">{row.uniqueId}</small></div> },
      { Header: tr('关联影片', 'Linked titles'), body: 'totalMovies' },
      { Header: tr('已翻译', 'Translations'), Cell: ({ row }) => Object.keys(row.nameLocalized || {}).filter((v) => v !== base).length },
    ]),
    { Header: tr('更新时间', 'Updated'), Cell: ({ row }) => row.updatedAt ?
      new Date(row.updatedAt).toLocaleString(operatorLocale(lang), { dateStyle: 'medium', timeStyle: 'short' }) : '—' },
    { Header: t.common.active, Cell: ({ row }) =>
      <Switch label={t.common.active + ' · ' + identifier(row)} value={row.isActive} onChange={() => open('toggle', row)} /> },
    { Header: t.common.action, Cell: ({ row }) => <div className="action-button">
      <button aria-label={t.common.edit + ' · ' + identifier(row)} onClick={() => open('edit', row)}>
        <TablerIcon name="pencil" size={18} />
      </button>
      <button aria-label={t.common.delete + ' · ' + identifier(row)} onClick={() => open('remove', row)}>
        <TablerIcon name="trash" size={18} />
      </button>
    </div> },
  ];

  return (
    <Layout t={t} lang={lang} setLang={setLang}>
      <div className="ops-heading">
        <h1>{title}</h1>
        <button className="plans-add ops-primary" disabled={!list} onClick={() => open('edit')}>
          <TablerIcon name="plus" size={18} />{add}
        </button>
      </div>
      <section className="cfg-group plan-context">
        <div className="reward-line">
          <h2>{banner ? tr('横幅素材库', 'Banner library') : tr('分类展示', 'Category visibility')}</h2>
          <div><Link href="/filmList">{banner ? tr('管理首页轮播', 'Manage home carousel') : t.sidebar.filmList} →</Link></div>
        </div>
        <p>{banner ? tr('此处的启用状态仅用于素材管理。首页轮播请在影片列表开启对应影片的「轮播图」。',
          'This switch marks assets as active in the library. Choose titles for the home carousel in the film list.')
          : tr('停用后，首页分类和分类筛选将隐藏此入口，影片仍按原发布设置展示。关联数包含未发布影片。',
            'Disabling hides the category from home and genre filters. It keeps titles published. Counts include unpublished titles.')}</p>
      </section>
      {notice && <p className="ops-result" role="status">{notice}</p>}
      <div className="user-table txn-list">
        <div className="user-table-top"><h2>{title}{list && ' · ' + list.total}</h2>
          <button onClick={refresh}>{tr('刷新', 'Refresh')}</button>
        </div>
        <Table columns={columns} rows={list?.rows} lang={lang} loading={!list && !failed}
          error={failed && tr('加载失败，请重试', 'Unable to load this list')} onRetry={refresh}
          emptyText={banner ? tr('暂无横幅，可上传图片建立素材库。', 'Upload your first banner.')
            : tr('请先新增分类，再到影片列表关联影片。', 'Add a category before assigning titles.')} />
        <Pagination activePage={page} total={list?.total} rowsPerPage={size} lang={lang}
          onPageChange={setPage} onRowsPerPageChange={(n) => { setPage(1); setSize(n); }} />
      </div>
      <Modal open={!!draft} onClose={() => !busy && setDraft(null)} width={480} title={action}
        footer={draft && <div className="report-actions">
          <button type="button" disabled={busy} onClick={() => setDraft(null)}>{t.common.close}</button>
          {!blocked && <button type="submit" form="catalog-editor" disabled={busy}
            className={removing ? 'catalog-danger' : 'report-primary'}>
            {busy ? tr('处理中…', 'Working…') : removing || toggle ? action : t.common.save}
          </button>}
        </div>}>
        {draft && <form id="catalog-editor" onSubmit={save} className="reward-editor plan-editor">
          {removing || toggle ? <>
            {banner && preview(draft)}
            <strong dir="auto">{identifier(draft)}</strong>
            {blocked ? <p role="alert">{inUse}</p> : removing ?
              <p>{tr('确认删除这条记录？删除后无法撤销。', 'Delete this record? This cannot be undone.')}</p>
              : <p>{banner ? tr('仅更新素材库状态。', 'Only the library status will change.')
                : tr('将更改分类入口的可见性，影片发布状态保持不变。', 'Changes category visibility only. Publishing is unchanged.')}</p>}
          </> : <>
            {banner ? <>
              {draft.image && <BannerPreview key={draft.image} image={draft.image} label={missing}
                onError={() => set('broken', true)} />}
              <label className="catalog-upload">
                {busy ? tr('处理中…', 'Working…') : draft.image ? tr('更换图片', 'Replace image') : tr('上传图片', 'Upload image')}
                <input type="file" accept="image/jpeg,image/png,image/webp,image/avif,image/gif" disabled={busy} onChange={upload} />
              </label>
              <small>JPG · PNG · WebP · AVIF · GIF</small>
            </> : <Translations draft={draft} set={set} base={base} tr={tr} />}
            <label className="cfg-toggle"><span>{t.common.active}</span>
              <input role="switch" type="checkbox" checked={draft.isActive}
                onChange={(e) => set('isActive', e.target.checked)} />
            </label>
          </>}
          {error && <p role="alert">{error}</p>}
        </form>}
      </Modal>
    </Layout>
  );
}
