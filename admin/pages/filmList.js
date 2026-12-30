import { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import Layout from '../components/Layout';
import TablerIcon from '../components/TablerIcon';
import Link from 'next/link';
import Pagination from '../components/Pagination';
import Modal from '../components/Modal';
import Switch from '../components/Switch';
import Input from '../components/Input';
import Button from '../components/Button';
import { api, API_BASE_URL } from '../lib/api';
import { i18n, uiText, uiCopy, operatorLocale } from '../lib/i18n';
import useLang from '../lib/useLang';
import { LOCALE_TAGS, LOCALE_LABELS, DEFAULT_LOCALE } from '../lib/locales';
import { toast } from '../components/Toast';

const copy = {
  zh: {
    all: '全部状态', active: '已启用', inactive: '已停用', scheduled: '待发布', takedown: '已撤下',
    search: '搜索', placeholder: '片名、分类或完整编号', status: '发布状态', reset: '清空筛选',
    failed: '无法读取影片列表，请检查网络或权限。', retry: '重试', loading: '正在读取影片…',
    noMatch: '没有符合条件的影片', enable: '启用', disable: '停用', noCover: '暂无封面', noEpisodes: '未添加剧集',
    confirm: '确认改变影片的启用状态？此操作会影响前台展示和播放权限。',
    date: '本地时间', zones: '地区代码请使用两个英文字母，以逗号分隔。', saved: '影片已保存',
    changed: '已更新', error: '未能确认操作结果，请刷新列表核对。', invalid: '请输入有效时间和非负整数。',
    categories: '读取分类失败', vip: '会员专属', summary: '简介', refresh: '刷新影片',
    vipHint: '开启后，非会员将无法观看本片，包括免费和已解锁的剧集。',
  },
  en: {
    all: 'All statuses', active: 'Enabled', inactive: 'Disabled', scheduled: 'Scheduled', takedown: 'Withdrawn',
    search: 'Search', placeholder: 'Title, category or exact ID', status: 'Publication status', reset: 'Clear filters',
    failed: 'Could not load titles. Check your connection or permissions.', retry: 'Retry', loading: 'Loading titles…',
    noMatch: 'No matching titles', enable: 'Enable', disable: 'Disable', noCover: 'No cover', noEpisodes: 'No episodes',
    confirm: 'Change availability? This affects discovery and playback.',
    date: 'Local time', zones: 'Use comma-separated two-letter region codes.', saved: 'Title saved',
    changed: 'Updated', error: 'Unable to confirm. Refresh to check the latest state.', invalid: 'Enter a valid date and a non-negative whole number.',
    categories: 'Cannot load categories', vip: 'Members only', summary: 'Synopsis', refresh: 'Refresh titles',
    vipHint: 'Only members can watch this title, including free and previously unlocked episodes.',
  },
};
const states = ['all', 'active', 'scheduled', 'inactive', 'takedown'];

function statusOf(item) {
  if (item.takedownStatus === 'takedown') return 'takedown';
  if (!item.isActive) return 'inactive';
  if (new Date(item.publishAt || item.releaseDate) > new Date()) return 'scheduled';
  return 'active';
}

function localInput(value) {
  if (!value) return '';
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function Poster({ src, label }) {
  const [failed, setFailed] = useState(false);
  return src && !failed ? <img loading="lazy" src={src} alt="" onError={() => setFailed(true)} />
    : <span className="catalog-no-cover"><i className="bi bi-image" />{label}</span>;
}

// 兼容相对路径与已带域名的绝对路径
const fileUrl = (p) => (p ? (/^https?:\/\//i.test(p) ? p : `${API_BASE_URL}${p}`) : '');

const EMPTY_FORM = {
  type: 'web_series',
  categoryId: '',
  name: '',
  description: '',
  maxAdsForFreeView: '',
  posterFile: null,
  posterUrl: '',
  posterPreview: '',
  bannerFile: null,
  bannerUrl: '',
  bannerPreview: '',
  isTrending: false,
  isAutoAnimateBanner: false,
  vipUnlock: false,
  // L36 本地化：map 形如 { 'en-US': '....', 'zh-Hant': '...' }
  nameLocalized: {},
  descriptionLocalized: {},
  aliasesLocalized: {},
  thumbnailLocalized: {},
  bannerLocalized: {},
  publishAt: '',
  allowedRegions: '',
  takedownStatus: 'published',
};

// 原版 filmList：user-table-top（标题 + new-fake-btn）+ primeMain table-custom（14 列）+ custom-pagination
export default function FilmList() {
  const router = useRouter();
  const [lang, setLang] = useLang('zh');
  const t = i18n[lang];
  const [categories, setCategories] = useState([]);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [errors, setErrors] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const [locLocale, setLocLocale] = useState('en-US');
  const [preview, setPreview] = useState(null);
  const [previewing, setPreviewing] = useState(false);
  useEffect(() => () => { if (form.posterPreview) URL.revokeObjectURL(form.posterPreview); }, [form.posterPreview]);
  useEffect(() => () => { if (form.bannerPreview) URL.revokeObjectURL(form.bannerPreview); }, [form.bannerPreview]);

  const [term, setTerm] = useState('');
  const [version, update] = useState(0);
  const [busy, setBusy] = useState('');
  const [categoryFailed, setCategoryFailed] = useState(false);
  const [result, setResult] = useState(null);
  const c = uiCopy(lang, copy);
  const search = typeof router.query.search === 'string' ? router.query.search.slice(0, 80) : '';
  const state = states.includes(router.query.state) ? router.query.state : 'all';
  const page = Math.max(1, parseInt(router.query.page, 10) || 1);
  const size = [5, 10, 15, 20].includes(Number(router.query.size)) ? Number(router.query.size) : 20;
  const navigate = (changes) => router.push({
    pathname: '/filmList', query: { page: 1, size, search, state, ...changes },
  }, undefined, { shallow: true });
  const url = '/api/admin/movieSeries/fetchAllMediaContent?' + new URLSearchParams({ start: page, limit: size, state, search });
  const key = url + '#' + version;
  const load = () => update((n) => n + 1);
  const current = result?.key === key ? result : null;
  useEffect(() => setTerm(search), [search]);
  useEffect(() => {
    if (!router.isReady) return;
    let active = true;
    api.get(url).then((res) => {
      if (!active) return;
      if (!res?.status || !Array.isArray(res.data)) throw new Error();
      const last = Math.max(1, Math.ceil(res.total / size));
      if (page > last) {
        router.replace({ pathname: '/filmList', query: { ...router.query, page: last } }, undefined, { shallow: true });
        return;
      }
      setResult({ key, rows: res.data, total: res.total });
    }).catch(() => { if (active) setResult({ key, failed: true }); });
    return () => { active = false; };
  }, [router.isReady, key, page, size, url]);

  const loadCategories = () => {
    setCategoryFailed(false);
    api.get('/api/admin/category/getFilmCategoryOptions').then((res) => {
      if (!res.status || !Array.isArray(res.data)) throw new Error();
      setCategories(res.data);
    }).catch(() => setCategoryFailed(true));
  };
  useEffect(loadCategories, []);

  const set = (key, value) => {
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((e) => ({ ...e, [key]: '' }));
  };

  const openAdd = () => {
    setPreview(null);
    setLocLocale('en-US');
    setEditing(null);
    setForm(EMPTY_FORM);
    setErrors({});
    setOpen(true);
  };

  const openEdit = (row) => {
    setEditing(row);
    setForm({
      type: row.type === 1 ? 'movie' : 'web_series', // 后端 1=电影 2=剧集
      categoryId: row.categoryId || '',
      name: row.name || '',
      description: row.description || '',
      maxAdsForFreeView: row.maxAdsForFreeView ?? '',
      posterFile: null,
      posterUrl: row.thumbnail || row.poster || '',
      posterPreview: '',
      bannerFile: null,
      bannerUrl: row.banner || '',
      bannerPreview: '',
      isTrending: !!row.isTrending,
      isAutoAnimateBanner: !!row.isAutoAnimateBanner,
      vipUnlock: !!row.vipUnlock,
      nameLocalized: { ...(row.nameLocalized || {}) },
      descriptionLocalized: { ...(row.descriptionLocalized || {}) },
      aliasesLocalized: Object.fromEntries(
        Object.entries(row.aliasesLocalized || {}).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : String(v ?? '')])
      ),
      thumbnailLocalized: { ...(row.thumbnailLocalized || {}) },
      bannerLocalized: { ...(row.bannerLocalized || {}) },
      publishAt: localInput(row.publishAt),
      allowedRegions: (row.allowedRegions || []).join(', '),
      takedownStatus: row.takedownStatus || 'published',
    });
    setLocLocale('en-US');
    setPreview(null);
    setErrors({});
    setOpen(true);
  };

  const validate = () => {
    const e = {};
    if (!form.name.trim()) e.name = t.film.pleaseEnterName;
    if (!form.description.trim()) e.description = t.film.pleaseEnterDescription;
    if (!form.categoryId) e.category = t.film.pleaseSelectCategory;
    if (form.maxAdsForFreeView === '' || form.maxAdsForFreeView == null) {
      e.maxAdsForFreeView = t.film.pleaseEnterMaxAds;
    }
    if (!form.type) e.type = t.film.pleaseSelectType;
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const uploadFile = async (file, folder) => {
    const fd = new FormData();
    fd.append('folderStructure', folder);
    fd.append('keyName', file.name);
    fd.append('content', file);
    const res = await api.upload('/api/admin/file/upload-file', fd);
    if (res.status && (res.url || (res.data && res.data.url))) {
      return res.url || res.data.url;
    }
    return null;
  };

  // L36：把输入写入指定语言的条目（不进标量，标量由默认语言同步）
  const setLocalized = (field, value) => {
    if (locLocale === DEFAULT_LOCALE && field !== 'aliases') {
      set(field === 'thumbnail' ? 'posterUrl' : field, value);
      return;
    }
    setForm((f) => ({
      ...f,
      [`${field}Localized`]: { ...(f[`${field}Localized`] || {}), [locLocale]: value },
    }));
  };

  // 预览：读后台数据库当前状态（不落草稿），复用与客户端一致的回退链
  const runPreview = async () => {
    if (!editing?._id) {
      toast.error(t.film.previewNeedSaved);
      return;
    }
    setPreviewing(true);
    try {
      const res = await api.get(
        `/api/admin/movieSeries/previewLocalized?movieWebseriesId=${editing._id}&locale=${encodeURIComponent(locLocale)}`
      );
      setPreview(res.status ? res.data : { error: res.message || 'preview failed' });
    } catch (e) {
      setPreview({ error: e?.message || 'preview failed' });
    } finally {
      setPreviewing(false);
    }
  };

  const handleSave = async () => {
    if (submitting || !validate()) return;
    if (!Number.isInteger(Number(form.maxAdsForFreeView)) || Number(form.maxAdsForFreeView) < 0 ||
        (form.publishAt && Number.isNaN(Date.parse(form.publishAt)))) return toast.error(c.invalid);
    if (form.allowedRegions.trim() && form.allowedRegions.split(/[,，]/).some((v) => !/^[a-z]{2}$/i.test(v.trim()))) {
      return toast.error(c.zones);
    }
    setSubmitting(true);
    try {
      let poster = form.posterUrl;
      if (form.posterFile) {
        const url = await uploadFile(form.posterFile, 'LumeDrama/admin/filmPoster');
        if (!url) {
          toast.error(t.film.failedToUploadPoster);
          setSubmitting(false);
          return;
        }
        poster = url;
      }
      let banner = form.bannerUrl;
      if (form.bannerFile) {
        const url = await uploadFile(form.bannerFile, 'LumeDrama/admin/filmBanner');
        if (!url) {
          toast.error(t.film.failedToUploadBanner);
          setSubmitting(false);
          return;
        }
        banner = url;
      }
      const body = {
        name: form.name.trim(),
        description: form.description.trim(),
        categoryId: form.categoryId,
        thumbnail: poster, // 后端 MovieSeries 字段名为 thumbnail（原版合约中的 poster）
        banner,
        maxAdsForFreeView: Number(form.maxAdsForFreeView),
        type: form.type === 'movie' ? 1 : 2,
        // L36 本地化：标量字段即默认语言条目，后台提交时一并写回
        nameLocalized: { ...form.nameLocalized, [DEFAULT_LOCALE]: form.name.trim() },
        descriptionLocalized: { ...form.descriptionLocalized, [DEFAULT_LOCALE]: form.description.trim() },
        thumbnailLocalized: { ...form.thumbnailLocalized, [DEFAULT_LOCALE]: poster },
        bannerLocalized: { ...form.bannerLocalized, [DEFAULT_LOCALE]: banner },
        aliasesLocalized: Object.fromEntries(
          Object.entries(form.aliasesLocalized || {}).map(([k, v]) => [
            k,
            String(v)
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
          ])
        ),
      };
      // 改名时不把旧表单里的发布、权限和推荐设置写回，避免恢复已撤片的剧集。
      for (const field of ['vipUnlock', 'isTrending', 'isAutoAnimateBanner']) {
        if (!editing || form[field] !== !!editing[field]) body[field] = form[field];
      }
      if (!editing || form.publishAt !== localInput(editing.publishAt)) {
        body.publishAt = form.publishAt ? new Date(form.publishAt).toISOString() : null;
      }
      if (!editing || form.allowedRegions !== (editing.allowedRegions || []).join(', ')) {
        body.allowedRegions = form.allowedRegions.replaceAll('，', ',');
      }
      if (!editing || form.takedownStatus !== (editing.takedownStatus || 'published')) {
        body.takedownStatus = form.takedownStatus;
      }
      const res = editing
        ? await api.put('/api/admin/movieSeries/updateContent', {
            ...body,
            movieWebseriesId: editing._id,
          })
        : await api.post('/api/admin/movieSeries/createContent', body);
      if (res.status) {
        toast.success(c.saved);
        setOpen(false);
        load();
      } else {
        toast.error(res.message || t.film.anErrorOccurred);
      }
    } catch (err) {
      toast.error(t.film.errorProcessingRequest);
    } finally {
      setSubmitting(false);
    }
  };

  const perform = async (row, action) => {
    if (busy) return;
    const remove = action === 'removeMovieSeries';
    if ((remove || action === 'toggleActiveStatus') &&
        !window.confirm(row.name + '\n' + (remove ? t.film.deleteFilmWarning : c.confirm))) return;
    setBusy(row._id);
    try {
      const endpoint = '/api/admin/movieSeries/' + action + '?movieWebseriesId=' + row._id;
      const res = remove ? await api.del(endpoint) : await api.put(endpoint);
      if (!res?.status) throw new Error();
      toast.success(c.changed);
    } catch {
      toast.error(c.error);
    } finally {
      load();
      setBusy('');
    }
  };

  return (
    <Layout t={t} lang={lang} setLang={setLang}>
      <header className="ops-heading">
        <h1>{t.film.title}</h1>
        <div className="catalog-actions">
          <button type="button" aria-label={c.refresh} disabled={!current} onClick={load}><i className="bi bi-arrow-clockwise" /></button>
          <button type="button" className="catalog-primary" onClick={openAdd}><TablerIcon name="plus" size={18} />{t.film.new}</button>
        </div>
      </header>
      <section className="catalog-list">
        <div className="catalog-toolbar">
          <select value={state} aria-label={c.status} onChange={(e) => navigate({ state: e.target.value })}>
            {states.map((key) => <option key={key} value={key}>{c[key]}</option>)}
          </select>
          <form onSubmit={(e) => { e.preventDefault(); navigate({ search: term.trim() }); }} role="search">
            <input type="search" placeholder={c.placeholder} aria-label={c.placeholder} value={term}
              onChange={(e) => setTerm(e.target.value)} maxLength={80} />
            <button type="submit">{c.search}</button>
          </form>
          {(state !== 'all' || search) && <button onClick={() => navigate({ search: '', state: 'all' })}>{c.reset}</button>}
        </div>
        {!current ? <div role="status" className="ops-feedback">{c.loading}</div>
          : current.failed ? <div role="alert" className="ops-feedback">{c.failed}<button onClick={load}>{c.retry}</button></div>
          : !current.rows.length ? <div role="status" className="ops-feedback">{search || state !== 'all' ? c.noMatch : t.common.noDataFound}</div>
          : current.rows.map((row) => {
            const status = statusOf(row);
            const episodes = '/ViewShortVideo?movieSeriesId=' + row._id;
            const poster = fileUrl(row.poster || row.thumbnail);
            return <article key={row._id} aria-busy={busy === row._id}>
              <Poster key={poster} src={poster} label={c.noCover} />
              <div className="catalog-info">
                <div>
                  <span className={'catalog-state state-' + status}>{c[status]}</span>
                  {row.vipUnlock && <span>{c.vip}</span>}
                  <span>{row.category}</span>
                </div>
                <h2><Link href={episodes}>{row.name}</Link></h2>
                <p>{row.totalShortVideos ? t.film.totalEpisodes + ' ' + row.totalShortVideos : c.noEpisodes}
                  {row.publishAt && <> · <time>{new Date(row.publishAt).toLocaleString(operatorLocale(lang))}</time></>}</p>
                <details>
                  <summary>{c.summary}</summary>
                  <p>{row.description || '—'}</p>
                  <p>{t.film.maxAdsForFreeView} · {row.maxAdsForFreeView ?? '—'}</p>
                  <p>{t.common.date} · {new Date(row.createdAt || row.releaseDate).toLocaleDateString()}</p>
                  <p>ID · <bdi>{row._id}</bdi></p>
                </details>
              </div>
              <div className="catalog-toggles">
                {[
                  ['isActive', t.common.active, 'toggleActiveStatus'],
                  ['isTrending', t.film.trending, 'toggleTrendingStatus'],
                  ['isAutoAnimateBanner', t.film.banner, 'toggleAutoAnimateBanner'],
                ].map(([field, label, action]) => <div key={field}>
                  <span>{label}</span>
                  <Switch label={label + ' · ' + row.name} value={row[field]} disabled={!!busy} onChange={() => perform(row, action)} />
                </div>)}
              </div>
              <div className="catalog-actions">
                <Link href={episodes} className="catalog-primary">{t.film.viewEpisodes}</Link>
                <Link href={episodes + '&type=add'}>{t.film.addEpisode}</Link>
                <button disabled={!!busy} onClick={() => openEdit(row)}>{t.common.edit}</button>
                <button className="catalog-remove" disabled={!!busy} onClick={() => perform(row, 'removeMovieSeries')}
                  aria-label={t.common.delete + ' · ' + row.name} title={t.common.delete}>
                  <i className="bi bi-trash3" />
                </button>
              </div>
            </article>;
          })}
        {current?.total > 0 && <Pagination total={current.total} rowsPerPage={size} activePage={page}
          onPageChange={(n) => navigate({ page: n })} onRowsPerPageChange={(n) => navigate({ size: n })} lang={lang} />}
      </section>

      <Modal
        open={open}
        onClose={() => { if (!submitting) setOpen(false); }}
        title={editing ? t.film.editFilm : t.film.addFilm}
        footer={
          <div className="m-3 d-flex justify-content-end">
            <Button
              btnName={t.common.close}
              newClass="close-model-btn"
              disabled={submitting}
              onClick={() => setOpen(false)}
            />
            <Button
              btnName={submitting ? t.film.submitting : t.common.submit}
              type="button"
              newClass="submit-btn"
              disabled={submitting}
              style={{
                borderRadius: '0.5rem',
                width: submitting ? '120px' : '80px',
                marginLeft: 10,
              }}
              onClick={handleSave}
            />
          </div>
        }
      >
        <form className="catalog-form" onSubmit={(e) => e.preventDefault()}>
          {categoryFailed && <div role="alert" className="ops-feedback">{c.categories}
            <button type="button" onClick={loadCategories}>{c.retry}</button></div>}
          <div className="row sound-add-box">
            <h3>{uiText(lang, '影片信息', 'Title details')}</h3>
            <div className="mt-3">
              <label className="form-label type-label">{t.film.type}</label>
              <div className="type-radio-group gap-3 d-flex">
                <div>
                  <input
                    type="radio"
                    id="web_series"
                    name="type"
                    value="web_series"
                    checked={form.type === 'web_series'}
                    disabled={!!editing}
                    onChange={(e) => set('type', e.target.value)}
                  />
                  <label htmlFor="web_series" className="type-label ms-2">
                    {t.film.webSeries}
                  </label>
                </div>
                <div className="ms-3">
                  <input
                    type="radio"
                    id="movie"
                    name="type"
                    value="movie"
                    checked={form.type === 'movie'}
                    disabled={!!editing}
                    onChange={(e) => set('type', e.target.value)}
                  />
                  <label htmlFor="movie" className="type-label ms-2">
                    {t.film.movie}
                  </label>
                </div>
              </div>
              {errors.type && <span className="type-error">{errors.type}</span>}
            </div>

            <div className="mt-2">
              <div className="selector-custom">
                <label htmlFor="category" className="label-selector-custom m-0">
                  {t.film.category}
                </label>
                <div style={{ minWidth: 120 }} className="form-group">
                  <div className="form-outline w-100">
                    <select
                      id="category"
                      className="form-select py-2 text-capitalize"
                      value={form.categoryId}
                      onChange={(e) => {
                        set('categoryId', e.target.value);
                        setErrors((er) => ({ ...er, category: '' }));
                      }}
                      style={{ borderRadius: '5px', maxHeight: '200px' }}
                    >
                      <option value="" disabled>
                        {t.film.selectCategory}
                      </option>
                      {form.categoryId && !categories.some((c) => c._id === form.categoryId) &&
                        <option disabled value={form.categoryId}>{uiText(lang, '原分类不可用', 'Previous category unavailable')}</option>}
                      {categories.map((c) => (
                        <option key={c._id} value={c.value || c._id}>
                          {c.label || c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>
              {errors.category && (
                <span className="error mb-2" style={{ fontSize: '15px', color: 'red' }}>
                  {errors.category}
                </span>
              )}
            </div>

            <div className="mt-2">
              <Input
                type="text"
                label={t.film.name}
                name="name"
                value={form.name}
                errorMessage={errors.name}
                onChange={(e) => set('name', e.target.value)}
              />
            </div>

            <div className="mt-2">
              <label htmlFor="filmDescription">{t.film.description}</label>
              <textarea id="filmDescription" name="description" className="form-control" rows={3} value={form.description}
                aria-invalid={!!errors.description} aria-describedby={errors.description ? 'description-error' : undefined}
                onChange={(e) => set('description', e.target.value)} />
              {errors.description && <p role="alert" id="description-error" className="errorMessage">{errors.description}</p>}
            </div>

            <div className="mt-2">
              <Input
                type="number"
                label={t.film.maxAdsForFreeView}
                name="maxAdsForFreeView"
                value={form.maxAdsForFreeView}
                errorMessage={errors.maxAdsForFreeView}
                onChange={(e) => set('maxAdsForFreeView', e.target.value)}
              />
            </div>

            <div className="row">
              <div className="mt-2 col-6">
                <Input
                  type="file"
                  name="posterFile" label={t.film.poster}
                  accept="image/*"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    setForm((f) => ({
                      ...f,
                      posterFile: file,
                      posterPreview: URL.createObjectURL(file),
                    }));
                    setErrors((er) => ({ ...er, posterImage: '' }));
                  }}
                />
                <div className="col-12 d-flex justify-content-start">
                  {form.posterPreview || form.posterUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={form.posterPreview || fileUrl(form.posterUrl)}
                      width={100}
                      height={150}
                      alt="Poster Thumbnail"
                    />
                  ) : null}
                </div>
              </div>
              <div className="mt-2 col-6">
                <Input
                  type="file"
                  name="bannerFile" label={t.film.banner}
                  accept="image/*"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    setForm((f) => ({
                      ...f,
                      bannerFile: file,
                      bannerPreview: URL.createObjectURL(file),
                    }));
                    setErrors((er) => ({ ...er, bannerImage: '' }));
                  }}
                />
                <div className="col-12 d-flex justify-content-start">
                  {form.bannerPreview || form.bannerUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={form.bannerPreview || fileUrl(form.bannerUrl)}
                      width={100}
                      height={150}
                      alt="Banner Thumbnail"
                    />
                  ) : null}
                </div>
              </div>
            </div>

            <h3>{uiText(lang, '多语言内容', 'Translations')}</h3>
            <div className="mt-2">
              <label className="m-0" htmlFor="locLocale">{t.film.contentLocale}</label>
              <select id="locLocale" disabled={previewing}
                className="form-select"
                value={locLocale}
                onChange={(e) => { setLocLocale(e.target.value); setPreview(null); }}
              >
                {LOCALE_TAGS.map((tag) => (
                  <option key={tag} value={tag}>
                    {LOCALE_LABELS[tag] || tag}
                  </option>
                ))}
              </select>
            </div>
            <div className="mt-2">
              <Input
                type="text"
                label={t.film.localizedName}
                name="localizedName"
                value={locLocale === DEFAULT_LOCALE ? form.name : form.nameLocalized?.[locLocale] || ''}
                onChange={(e) => setLocalized('name', e.target.value)}
              />
            </div>
            <div className="mt-2">
              <Input
                type="text"
                label={t.film.localizedDescription}
                name="localizedDescription"
                value={locLocale === DEFAULT_LOCALE ? form.description : form.descriptionLocalized?.[locLocale] || ''}
                onChange={(e) => setLocalized('description', e.target.value)}
              />
            </div>
            <div className="mt-2">
              <Input
                type="text"
                label={t.film.localizedAliases}
                name="localizedAliases"
                value={form.aliasesLocalized?.[locLocale] || ''}
                onChange={(e) => setLocalized('aliases', e.target.value)}
              />
            </div>
            <div className="mt-2">
              <Input
                type="text"
                label={t.film.localizedThumbnail}
                name="localizedThumbnail"
                value={locLocale === DEFAULT_LOCALE ? form.posterUrl : form.thumbnailLocalized?.[locLocale] || ''}
                disabled={locLocale === DEFAULT_LOCALE && !!form.posterFile}
                onChange={(e) => setLocalized('thumbnail', e.target.value)}
              />
            </div>

            <h3>{uiText(lang, '发布与地区', 'Publishing and regions')}</h3>
            <div className="row mt-2">
              <div className="col-6">
                <Input
                  type="datetime-local"
                  label={t.film.publishAt + ' (' + c.date + ')'}
                  name="publishAt"
                  value={form.publishAt}
                  onChange={(e) => set('publishAt', e.target.value)}
                />
              </div>
              <div className="col-6">
                <Input
                  type="text"
                  label={t.film.allowedRegions}
                  name="allowedRegions"
                  placeholder="IN,BD"
                  value={form.allowedRegions}
                  onChange={(e) => set('allowedRegions', e.target.value)}
                />
              </div>
            </div>
            <div className="mt-2">
              <label className="m-0" htmlFor="takedown">{t.film.takedownStatus}</label>
              <select id="takedown"
                className="form-select"
                value={form.takedownStatus}
                onChange={(e) => set('takedownStatus', e.target.value)}
              >
                <option value="published">{t.film.takedownPublished}</option>
                <option value="takedown">{t.film.takedownDown}</option>
              </select>
            </div>
            <div className="mt-2">
              <span>{c.vip}</span>
              <Switch
                label={c.vip} value={form.vipUnlock} disabled={submitting}
                onChange={(e) => set('vipUnlock', e.target.checked)}
              />
              {form.vipUnlock && <p role="status" className="small text-muted mb-0">{c.vipHint}</p>}
            </div>

            <div className="mt-2 d-flex gap-2 align-items-center">
              <Button
                btnName={previewing ? t.film.submitting : t.film.previewLocalized}
                type="button"
                onClick={runPreview}
                disabled={previewing}
              />
            </div>
            {preview && !preview.error ? (
              <div className="mt-1 small border rounded p-2">
                <div>
                  <strong>{t.film.previewTitle}</strong> — {preview.locale}
                </div>
                {['name', 'description', 'thumbnail', 'banner'].map((k) => (
                  <div key={k} className="text-break">
                    {k}: {String(preview.fields?.[k]?.value ?? '')}
                    <span className="text-muted">
                      {' '}
                      ({t.film.fallbackSource}: {preview.fields?.[k]?.source})
                    </span>
                  </div>
                ))}
                <div className="text-break">
                  aliases: {JSON.stringify(preview.fields?.aliases?.value ?? [])}
                  <span className="text-muted"> ({t.film.fallbackSource}: {preview.fields?.aliases?.source})</span>
                </div>
                <div className="text-muted">
                  publishAt: {String(preview.publishing?.publishAt ?? '-')} |{' '}
                  regions: {JSON.stringify(preview.publishing?.allowedRegions ?? [])} |{' '}
                  takedown: {String(preview.publishing?.takedownStatus ?? '-')}
                </div>
              </div>
            ) : null}
            {preview && preview.error ? (
              <div className="mt-1 small text-danger">{preview.error}</div>
            ) : null}

            <div className="mt-2">
              <label className="m-0">{t.film.trending}</label>
              <Switch
                label={t.film.trending} value={form.isTrending}
                onChange={(e) => set('isTrending', e.target.checked)}
              />
            </div>
            <div className="mt-2">
              <label className="m-0">{t.film.banner}</label>
              <Switch
                label={t.film.banner} value={form.isAutoAnimateBanner}
                onChange={(e) => set('isAutoAnimateBanner', e.target.checked)}
              />
            </div>
          </div>
        </form>
      </Modal>
    </Layout>
  );
}
