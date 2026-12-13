import { useEffect, useState } from 'react';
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
import SubtitleTrackEditor from '../components/SubtitleTrackEditor';
import { rowToSubtitleTracks, subtitleSummary } from '../lib/subtitleTracks';
import useLang from '../lib/useLang';
import { toast } from '../components/Toast';

// 原版使用 Tabler 图标 PlayerPlayFilled / LockFilled / LockOpen，
// 共享 TablerIcon 未收录 filled 变体，这里按原版 SVG 路径内联，保证像素一致。
const PlayerPlayFilled = ({ size = 24, color = '#e83a57', style }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill={color}
    style={style}
    aria-hidden="true"
  >
    <path d="M6 4v16a1 1 0 0 0 1.524 .852l13 -8a1 1 0 0 0 0 -1.704l-13 -8a1 1 0 0 0 -1.524 .852z" />
  </svg>
);

const LockFilled = ({ size = 18, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="currentColor"
    className={className}
    aria-hidden="true"
  >
    <path d="M12 2a5 5 0 0 1 5 5v3a3 3 0 0 1 3 3v6a3 3 0 0 1 -3 3h-10a3 3 0 0 1 -3 -3v-6a3 3 0 0 1 3 -3v-3a5 5 0 0 1 5 -5m0 12a2 2 0 0 0 -1.995 1.85l-.005 .15a2 2 0 1 0 2 -2m0 -10a3 3 0 0 0 -3 3v3h6v-3a3 3 0 0 0 -3 -3" />
  </svg>
);

const LockOpenIcon = ({ size = 18, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <path d="M5 11m0 2a2 2 0 0 1 2 -2h10a2 2 0 0 1 2 2v6a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2z" />
    <path d="M12 16m-1 0a1 1 0 1 0 2 0a1 1 0 0 1 -2 0" />
    <path d="M8 11v-5a4 4 0 0 1 8 0" />
  </svg>
);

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
  movieSeriesId: '',
  episodeNumber: '',
  duration: '',
  isLocked: false,
  coin: '',
  thumbnailFile: null,
  thumbnailUrl: '',
  thumbnailPreview: '',
  videoFile: null,
  videoUrl: '',
  subtitles: [],
};

// 原版 episodeList：user-table-top（仅标题）+ primeMain table-custom（10 列）+ 查看视频弹窗
export default function EpisodeList() {
  const [lang, setLang] = useLang('zh');
  const t = i18n[lang];
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [seriesOptions, setSeriesOptions] = useState([]);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [errors, setErrors] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const [viewVideo, setViewVideo] = useState(null);

  const load = () => {
    api.get(`/api/admin/shortVideo/fetchShortVideos?start=${page}&limit=${size}`).then((res) => {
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
    api.get('/api/admin/movieSeries/getAll').then((res) => {
      if (res.status) setSeriesOptions(res.data || []);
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
      movieSeriesId: (row.movieSeries && row.movieSeries._id) || '',
      episodeNumber: row.episodeNumber ?? '',
      duration: row.duration ?? '',
      isLocked: !!row.isLocked,
      coin: row.coin ?? '',
      thumbnailFile: null,
      thumbnailUrl: row.thumbnail || row.videoImage || '',
      thumbnailPreview: '',
      videoFile: null,
      videoUrl: row.video || row.videoUrl || '',
      subtitles: rowToSubtitleTracks(row),
    });
    setErrors({});
    setOpen(true);
  };

  const validate = () => {
    const e = {};
    if (!form.movieSeriesId) e.movieSeriesId = '请选择所属影片';
    if (form.episodeNumber === '' || form.episodeNumber == null) {
      e.episodeNumber = t.film.pleaseEnterEpisodeNumber;
    }
    if (!form.videoFile && !form.videoUrl) e.video = t.film.pleaseUploadVideo;
    if (form.coin === '' || form.coin == null || Number.isNaN(Number(form.coin))) {
      e.coin = t.film.pleaseEnterValidCoin;
    }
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
      let thumbnail = form.thumbnailUrl;
      if (form.thumbnailFile) {
        const url = await uploadFile(form.thumbnailFile, 'LumeDrama/admin/episodeImage');
        if (url) thumbnail = url;
      }
      let video = form.videoUrl;
      if (form.videoFile) {
        const url = await uploadFile(form.videoFile, 'LumeDrama/admin/episodeVideo');
        if (!url) {
          toast.error(t.film.failedToSubmitForm);
          setSubmitting(false);
          return;
        }
        video = url;
      }
      const subtitles = (form.subtitles || [])
        .filter((track) => track.language && track.url)
        .map((track, index) => ({
          language: track.language,
          url: track.url,
          label: track.label || '',
          status: track.status,
          sortOrder: index,
        }));
      const body = {
        movieSeriesId: form.movieSeriesId,
        episodeNumber: Number(form.episodeNumber),
        duration: Number(form.duration) || 0,
        coin: Number(form.coin) || 0,
        isLocked: form.isLocked,
        videoImage: thumbnail, // 后端 ShortVideo 字段名为 videoImage（原版合约中的 thumbnail）
        videoUrl: video, // 后端 ShortVideo 字段名为 videoUrl（原版合约中的 video）
        subtitles, // L38：后端归一化后双写 subtitleUrls 与 subtitleStatus
      };
      const res = editing
        ? await api.put('/api/admin/shortVideo/updateShortVideo', {
            ...body,
            shortVideoId: editing._id,
          })
        : await api.post('/api/admin/shortVideo/createShortVideo', body);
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

  const handleDelete = (row) => {
    if (!window.confirm(t.common.areYouSure)) return;
    api
      .del(
        `/api/admin/shortVideo/removeShortMedia?shortVideoId=${row._id}&movieSeriesId=${
          (row.movieSeries && row.movieSeries._id) || ''
        }`
      )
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
      Header: t.film.thumbnail,
      body: 'thumbnail',
      Cell: ({ row }) => {
        const src = fileUrl(row.thumbnail || row.videoImage);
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
      Header: t.film.video,
      body: 'video',
      Cell: ({ row }) => {
        const hasVideo = !!(row.video || row.videoUrl);
        if (!hasVideo) {
          return (
            <div
              className="d-flex align-items-center justify-content-center"
              style={{ width: '75px', height: '100px', margin: '0 auto' }}
            >
              <TablerIcon name="video-off" size={28} className="text-secondary" />
            </div>
          );
        }
        return (
          <div
            className="position-relative d-inline-block cursor-pointer"
            style={{ width: '75px', height: '100px' }}
            onClick={() => setViewVideo(row)}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={fileUrl(row.videoImage || row.thumbnail) || '/images/default-movie-poster.jpg'}
              width={75}
              height={100}
              alt="Thumbnail"
            />
            <div
              className="position-absolute rounded-1 top-0 start-0 w-100 h-100 d-flex align-items-center justify-content-center"
              style={{ background: 'rgba(0, 0, 0, 0.4)' }}
            >
              <PlayerPlayFilled
                size={28}
                color="#e83a57"
                style={{ background: '#fff', borderRadius: '50%', padding: '5px' }}
              />
            </div>
          </div>
        );
      },
    },
    {
      Header: t.film.movieSeries,
      body: 'movieSeries',
      Cell: ({ row }) => (
        <div className="userTableImage">
          <span>{row.movieSeries ? row.movieSeries.name : '-'}</span>
        </div>
      ),
    },
    {
      Header: t.film.episodeNumber,
      body: 'episodeNumber',
      Cell: ({ row }) => (
        <div className="userTableImage">
          <span>{row.episodeNumber}</span>
        </div>
      ),
    },
    {
      Header: t.film.durationSeconds,
      body: 'duration',
      Cell: ({ row }) => (
        <div className="userTableImage">
          <span>{row.duration}</span>
        </div>
      ),
    },
    {
      Header: t.film.subtitleTracks,
      body: 'subtitles',
      Cell: ({ row }) => {
        const summary = subtitleSummary(row);
        return (
          <div className="userTableImage text-nowrap">
            <span>{summary || '-'}</span>
          </div>
        );
      },
    },
    {
      Header: t.film.lockStatus,
      body: 'isLocked',
      Cell: ({ row }) => (
        <div className="userTableImage">
          <span>
            {row.isLocked ? (
              <LockFilled size={18} className="text-danger" />
            ) : (
              <LockOpenIcon size={18} className="text-success" />
            )}
          </span>
        </div>
      ),
    },
    {
      Header: t.film.coins,
      body: 'coin',
      Cell: ({ row }) => (
        <div className="">
          <span>{row.coin}</span>
        </div>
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
        <div>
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
                  {t.film.episodeList}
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
        title={editing ? t.film.editEpisodeList : t.film.addEpisodeList}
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
            <div className="mt-2">
              <div className="selector-custom">
                <label htmlFor="movieSeriesId" className="label-selector-custom m-0">
                  {t.film.filmListLabel}
                </label>
                <div style={{ minWidth: 120 }} className="form-group">
                  <div className="form-outline w-100">
                    <select
                      id="movieSeriesId"
                      className="form-select py-2 text-capitalize"
                      value={form.movieSeriesId}
                      onChange={(e) => {
                        set('movieSeriesId', e.target.value);
                        setErrors((er) => ({ ...er, movieSeriesId: '' }));
                      }}
                      style={{ borderRadius: '5px', maxHeight: '200px' }}
                    >
                      <option value="" disabled>
                        {t.film.selectCategory}
                      </option>
                      {seriesOptions.map((s) => (
                        <option key={s._id} value={s._id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>
              {errors.movieSeriesId && (
                <span className="error mb-2" style={{ fontSize: '15px', color: 'red' }}>
                  {errors.movieSeriesId}
                </span>
              )}
            </div>

            <div className="mt-2">
              <Input
                type="number"
                label={t.film.episodeNumber}
                name="episodeNumber"
                value={form.episodeNumber}
                errorMessage={errors.episodeNumber}
                onChange={(e) => set('episodeNumber', e.target.value)}
              />
            </div>

            <div className="mt-2">
              <Input
                type="number"
                label={t.film.durationSeconds}
                name="duration"
                value={form.duration}
                errorMessage={errors.duration}
                onChange={(e) => set('duration', e.target.value)}
              />
            </div>

            <div className="mt-2">
              <label className="m-0">{t.film.lockStatus}</label>
              <Switch
                label={t.film.lockStatus} value={form.isLocked}
                onChange={(e) => set('isLocked', e.target.checked)}
              />
            </div>

            <div className="mt-2">
              <Input
                type="number"
                label={t.film.coin}
                name="coin"
                value={form.coin}
                errorMessage={errors.coin}
                onChange={(e) => set('coin', e.target.value)}
              />
            </div>

            <div className="row">
              <div className="mt-2 col-6">
                <Input
                  type="file"
                  label={t.film.thumbnail}
                  accept="image/*"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    setForm((f) => ({
                      ...f,
                      thumbnailFile: file,
                      thumbnailPreview: URL.createObjectURL(file),
                    }));
                  }}
                />
                <div className="col-12 d-flex justify-content-start">
                  {form.thumbnailPreview || form.thumbnailUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={form.thumbnailPreview || fileUrl(form.thumbnailUrl)}
                      width={100}
                      height={150}
                      alt="Thumbnail"
                    />
                  ) : null}
                </div>
              </div>
              <div className="mt-2 col-6">
                <Input
                  type="file"
                  label={t.film.video}
                  accept="video/*"
                  errorMessage={errors.video}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    setForm((f) => ({ ...f, videoFile: file, videoUrl: '' }));
                    setErrors((er) => ({ ...er, video: '' }));
                  }}
                />
                {form.videoUrl ? (
                  <p className="m-0 mt-1 text-muted" style={{ fontSize: 12 }}>
                    {form.videoUrl}
                  </p>
                ) : null}
              </div>
            </div>

            <SubtitleTrackEditor
              value={form.subtitles}
              onChange={(next) => set('subtitles', next)}
              t={t}
              uploadFile={(file) => uploadFile(file, 'LumeDrama/admin/subtitles')}
            />
          </div>
        </form>
      </Modal>

      <Modal
        open={!!viewVideo}
        onClose={() => setViewVideo(null)}
        title={t.film.viewVideo}
        footer={
          <div className="m-3 d-flex justify-content-center">
            <Button
              btnName={t.common.close}
              newClass="close-model-btn"
              onClick={() => setViewVideo(null)}
            />
          </div>
        }
      >
        <div className="d-flex justify-content-center" style={{ maxWidth: '100%' }}>
          {viewVideo ? (
            <video
              src={fileUrl(viewVideo.video || viewVideo.videoUrl)}
              controls
              style={{ width: '100%' }}
            />
          ) : null}
        </div>
      </Modal>
    </Layout>
  );
}
