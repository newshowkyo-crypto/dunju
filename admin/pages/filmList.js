import { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import Layout from '../components/Layout';
import TablerIcon from '../components/TablerIcon';
import Table from '../components/Table';
import Pagination from '../components/Pagination';
import Modal from '../components/Modal';
import Switch from '../components/Switch';
import Input from '../components/Input';
import Button from '../components/Button';
import { api, API_BASE_URL } from '../lib/api';
import { i18n } from '../lib/i18n';
import useLang from '../lib/useLang';
import { toast } from '../components/Toast';

// 日期统一 DD/MM/YYYY，空值显示 '-'
const fmtDate = (d) => {
  if (!d) return '-';
  const dt = new Date(d);
  if (Number.isNaN(dt.getTime())) return '-';
  return dt.toLocaleDateString('en-GB');
};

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
};

// 原版 filmList：user-table-top（标题 + new-fake-btn）+ primeMain table-custom（14 列）+ custom-pagination
export default function FilmList() {
  const router = useRouter();
  const [lang, setLang] = useLang('zh');
  const t = i18n[lang];
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [categories, setCategories] = useState([]);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [errors, setErrors] = useState({});
  const [submitting, setSubmitting] = useState(false);

  const load = () => {
    api
      .get(`/api/admin/movieSeries/fetchAllMediaContent?start=${page}&limit=${size}`)
      .then((res) => {
        if (res.status) {
          setRows(res.data || []);
          setTotal(res.total || 0);
        }
      });
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, size]);

  useEffect(() => {
    api.get('/api/admin/category/getFilmCategoryOptions').then((res) => {
      if (res.status) setCategories(res.data || []);
    });
  }, []);

  const set = (key, value) => {
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((e) => ({ ...e, [key]: '' }));
  };

  const openAdd = () => {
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
    });
    setErrors({});
    setOpen(true);
  };

  const validate = () => {
    const e = {};
    if (!form.name) e.name = t.film.pleaseEnterName;
    if (!form.description) e.description = t.film.pleaseEnterDescription;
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

  const handleSave = async () => {
    if (!validate()) return;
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
        name: form.name,
        description: form.description,
        categoryId: form.categoryId,
        thumbnail: poster, // 后端 MovieSeries 字段名为 thumbnail（原版合约中的 poster）
        banner,
        maxAdsForFreeView: Number(form.maxAdsForFreeView),
        type: form.type === 'movie' ? 1 : 2,
        isTrending: form.isTrending,
        isAutoAnimateBanner: form.isAutoAnimateBanner,
      };
      const res = editing
        ? await api.put('/api/admin/movieSeries/updateContent', {
            ...body,
            movieWebseriesId: editing._id,
          })
        : await api.post('/api/admin/movieSeries/createContent', body);
      if (res.status) {
        toast.success(res.message);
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

  const toggleAutoAnimateBanner = (row) => {
    api
      .put(`/api/admin/movieSeries/toggleAutoAnimateBanner?movieWebseriesId=${row._id}`)
      .then((res) => {
        if (res.status) {
          const enabled = res.data ? res.data.isAutoAnimateBanner : !row.isAutoAnimateBanner;
          toast.success(enabled ? t.film.bannerEnabled : t.film.bannerDisabled);
          load();
        } else {
          toast.error(res.message);
        }
      })
      .catch((err) => toast.error(err.message));
  };

  const toggleTrending = (row) => {
    api
      .put(`/api/admin/movieSeries/toggleTrendingStatus?movieWebseriesId=${row._id}`)
      .then((res) => {
        if (res.status) {
          toast.success(res.message);
          load();
        } else {
          toast.error(res.message);
        }
      })
      .catch((err) => toast.error(err.message));
  };

  const toggleActive = (row) => {
    api
      .put(`/api/admin/movieSeries/toggleActiveStatus?movieWebseriesId=${row._id}`)
      .then((res) => {
        if (res.status) {
          toast.success(res.message);
          load();
        } else {
          toast.error(res.message);
        }
      })
      .catch((err) => toast.error(err.message));
  };

  const handleDelete = (row) => {
    // 原版此处使用 film.deleteFilmWarning 作为二次确认文案
    if (!window.confirm(t.film.deleteFilmWarning)) return;
    api
      .del(`/api/admin/movieSeries/removeMovieSeries?movieWebseriesId=${row._id}`)
      .then((res) => {
        if (res.status) {
          toast.success(res.message);
          load();
        } else {
          toast.error(res.message);
        }
      })
      .catch((err) => toast.error(err.message));
  };

  const columns = [
    {
      Header: t.common.no,
      body: 'no',
      Cell: ({ index }) => <span className="  text-nowrap">{(page - 1) * size + index + 1}</span>,
    },
    {
      Header: t.film.image,
      body: 'image',
      Cell: ({ row }) => {
        const src = fileUrl(row.poster || row.thumbnail);
        return src ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={src} width={75} height={100} alt="Thumbnail" />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img src="/images/default-movie-poster.jpg" width={75} height={100} alt="Thumbnail" />
        );
      },
    },
    {
      Header: t.film.category,
      body: 'category',
      Cell: ({ row }) => (
        <span
          className="text-capitalize   cursorPointer text-nowrap"
          style={{ paddingLeft: '10px' }}
        >
          {row.category || '-'}
        </span>
      ),
    },
    {
      Header: t.film.name,
      body: 'name',
      Cell: ({ row }) => (
        <span
          className="text-capitalize   cursorPointer"
          style={{ paddingLeft: '10px', width: '150px', display: 'inline-block', whiteSpace: 'wrap' }}
        >
          {row.name || '-'}
        </span>
      ),
    },
    {
      Header: t.film.description,
      body: 'description',
      Cell: ({ row }) => (
        <span
          className="text-capitalize cursorPointer"
          style={{
            display: '-webkit-box',
            WebkitBoxOrient: 'vertical',
            WebkitLineClamp: 3,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'normal',
            width: '180px',
          }}
        >
          {row.description || '-'}
        </span>
      ),
    },
    {
      Header: t.common.date,
      body: 'date',
      Cell: ({ row }) => (
        <span className="text-capitalize cursorPointer">
          {fmtDate(row.createdAt || row.releaseDate)}
        </span>
      ),
    },
    {
      Header: t.film.totalEpisodes,
      body: 'totalShortVideos',
      Cell: ({ row }) => (
        <span className="text-lowercase cursorPointer">
          {row.totalShortVideos === 0
            ? 0
            : row.totalShortVideos ?? row.videoCount ?? '-'}
        </span>
      ),
    },
    {
      Header: t.film.maxAdsForFreeView,
      body: 'maxAdsForFreeView',
      Cell: ({ row }) => (
        <span className="text-lowercase cursorPointer">{row.maxAdsForFreeView ?? '-'}</span>
      ),
    },
    {
      Header: t.film.banner,
      body: 'isAutoAnimateBanner',
      Cell: ({ row }) => (
        <Switch value={row.isAutoAnimateBanner} onChange={() => toggleAutoAnimateBanner(row)} />
      ),
    },
    {
      Header: t.film.trending,
      body: 'isTrending',
      Cell: ({ row }) => (
        <Switch value={row.isTrending} onChange={() => toggleTrending(row)} />
      ),
    },
    {
      Header: t.common.active,
      body: 'isActive',
      Cell: ({ row }) => <Switch value={row.isActive} onChange={() => toggleActive(row)} />,
    },
    {
      Header: t.film.addEpisode,
      body: 'episode',
      Cell: ({ row }) => (
        <div className="action-button">
          <Button
            btnIcon={<TablerIcon name="video-plus" size={18} className="text-secondary" />}
            onClick={() =>
              router.push(`/ViewShortVideo?movieSeriesId=${row._id}&type=add`)
            }
          />
        </div>
      ),
    },
    {
      Header: t.film.viewEpisodes,
      body: 'episodes',
      Cell: ({ row }) => (
        <div className="action-button">
          <Button
            btnIcon={<TablerIcon name="eye" size={18} className="text-secondary" />}
            onClick={() => router.push(`/ViewShortVideo?movieSeriesId=${row._id}`)}
          />
        </div>
      ),
    },
    {
      Header: t.common.action,
      body: 'action',
      Cell: ({ row }) => (
        <div className="action-button">
          <Button
            btnIcon={<TablerIcon name="pencil" size={18} className="text-secondary" />}
            onClick={() => openEdit(row)}
          />
          <Button
            btnIcon={<TablerIcon name="trash" size={18} className="text-secondary" />}
            onClick={() => handleDelete(row)}
          />
        </div>
      ),
    },
  ];

  return (
    <Layout t={t} lang={lang} setLang={setLang}>
      <div className="userPage">
        <div className="">
          <div className="user-table real-user mb-3">
            <div className="user-table-top">
              <div style={{ width: '100%' }}>
                <h5
                  style={{
                    fontWeight: '500',
                    fontSize: '20px',
                    marginTop: '5px',
                    marginBottom: '4px',
                  }}
                >
                  {t.film.title}
                </h5>
              </div>
              <div className="col-6 d-flex justify-content-end">
                <div className="ms-auto">
                  <div className="new-fake-btn d-flex ">
                    <button className="themeBtn text-center  " onClick={openAdd}>
                      <TablerIcon name="plus" size={20} className="" />
                      {t.film.new}
                    </button>
                  </div>
                </div>
              </div>
            </div>
            <Table
              columns={columns}
              rows={rows}
              rowKey="_id"
              colSpan={25}
              emptyText={t.common.noDataFound}
            />
            <Pagination
              type="server"
              total={total}
              rowsPerPage={size}
              activePage={page}
              onPageChange={setPage}
              onRowsPerPageChange={(n) => {
                setPage(1);
                setSize(n);
              }}
              lang={lang}
            />
          </div>
        </div>
      </div>

      <Modal
        open={open}
        onClose={() => setOpen(false)}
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
        <form>
          <div className="row sound-add-box" style={{ overflowX: 'hidden' }}>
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
                      id="formControlLg"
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
              <Input
                type="text"
                label={t.film.description}
                name="description"
                value={form.description}
                errorMessage={errors.description}
                onChange={(e) => set('description', e.target.value)}
              />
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
                  label={t.film.poster}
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
                  label={t.film.banner}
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

            <div className="mt-2">
              <label className="m-0">{t.film.trending}</label>
              <Switch
                value={form.isTrending}
                onChange={(e) => set('isTrending', e.target.checked)}
              />
            </div>
            <div className="mt-2">
              <label className="m-0">{t.film.banner}</label>
              <Switch
                value={form.isAutoAnimateBanner}
                onChange={(e) => set('isAutoAnimateBanner', e.target.checked)}
              />
            </div>
          </div>
        </form>
      </Modal>
    </Layout>
  );
}
