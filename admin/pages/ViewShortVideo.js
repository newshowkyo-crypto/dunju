import { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import { DragDropContext, Droppable, Draggable } from '@hello-pangea/dnd';
import Layout from '../components/Layout';
import TablerIcon from '../components/TablerIcon';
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

// 原版使用 Tabler 图标 LockFilled / LockOpen，共享 TablerIcon 未收录 filled 变体，
// 这里按原版 SVG 路径内联，保证像素一致。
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

// 原版 ViewShortVideo：user-table-top（标题 + 剧集总数/加载状态）+ DragDropContext 表格（9 列）
export default function ViewShortVideo() {
  const router = useRouter();
  const [lang, setLang] = useLang('zh');
  const t = i18n[lang];
  const movieSeriesId = router.query.movieSeriesId || '';
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [seriesName, setSeriesName] = useState('');
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [viewVideo, setViewVideo] = useState(null);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [errors, setErrors] = useState({});
  const [submitting, setSubmitting] = useState(false);

  const load = () => {
    if (!movieSeriesId) return;
    setLoading(true);
    api
      .get(
        `/api/admin/shortVideo/retrieveMovieSeriesVideoData?movieSeriesId=${movieSeriesId}&start=${page}&limit=${size}`
      )
      .then((res) => {
        if (res.status) {
          setRows(res.data || []);
          setTotal(res.total || 0);
        }
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    setPage(1);
    setRows([]);
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [movieSeriesId, page, size]);

  useEffect(() => {
    if (!movieSeriesId) return;
    api.get('/api/admin/movieSeries/getAll').then((res) => {
      if (res.status) {
        const cur = (res.data || []).find((m) => m._id === movieSeriesId);
        setSeriesName(cur ? cur.name : '');
      }
    });
  }, [movieSeriesId]);

  useEffect(() => {
    if (router.query.type === 'add') {
      openAdd();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router.query.type]);

  const hasMore = rows.length < total;

  const set = (key, value) => {
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((e) => ({ ...e, [key]: '' }));
  };

  const openAdd = () => {
    setEditing(null);
    setForm({ ...EMPTY_FORM, movieSeriesId });
    setErrors({});
    setOpen(true);
  };

  const openEdit = (row) => {
    setEditing(row);
    setForm({
      movieSeriesId,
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
        videoImage: thumbnail,
        videoUrl: video,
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
        `/api/admin/shortVideo/removeShortMedia?shortVideoId=${row._id}&movieSeriesId=${movieSeriesId}`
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

  const onDragEnd = (result) => {
    setDragging(false);
    if (!result.destination) return;
    const sourceIndex = result.source.index;
    const destIndex = result.destination.index;
    if (sourceIndex === destIndex) return;
    const sourceRow = rows[sourceIndex];
    if (!sourceRow || sourceRow.episodeNumber === 0) {
      toast.error(t.film.trailerCannotBeMoved);
      return;
    }
    const next = Array.from(rows);
    const [moved] = next.splice(sourceIndex, 1);
    next.splice(destIndex, 0, moved);
    setRows(next);
    // [推测] 后端按全剧集列表的下标重排，这里换算成全局下标
    const globalDest = (page - 1) * size + destIndex;
    api
      .patch(
        `/api/admin/shortVideo/editShortVideo?movieSeriesId=${movieSeriesId}&shortVideoId=${moved._id}&newEpisodePosition=${globalDest}`
      )
      .then((res) => {
        if (res.status) {
          toast.success(t.film.positionUpdated);
          load();
        } else {
          setRows(rows);
          toast.error(t.film.failedToUpdatePosition);
        }
      })
      .catch(() => {
        setRows(rows);
        toast.error(t.film.failedToUpdatePosition);
      });
  };

  const columns = [
    {
      Header: t.film.drag,
      body: 'drag',
      Cell: () => (
        <div
          className="drag-handle"
          style={{
            cursor: dragging ? 'grabbing' : 'grab',
            fontSize: '18px',
            color: '#666',
            textAlign: 'center',
            userSelect: 'none',
            padding: '5px',
            transition: 'all 0.2s ease',
          }}
        >
          ⋮⋮
        </div>
      ),
    },
    {
      Header: t.common.no,
      body: 'no',
      Cell: ({ index }) => <span className="text-nowrap">{(page - 1) * size + index + 1}</span>,
    },
    {
      Header: t.film.videoImage,
      body: 'image',
      Cell: ({ row }) => (
        <div className="userTableImage">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={fileUrl(row.videoImage || row.thumbnail) || '/images/default-movie-poster.jpg'}
            width={75}
            height={100}
            alt="Thumbnail"
          />
        </div>
      ),
    },
    {
      Header: t.film.episodeNumber,
      body: 'episodeNumber',
      Cell: ({ row }) => (
        <div className="userTableImage">
          <span>{row.episodeNumber === 0 ? t.film.trailer : row.episodeNumber}</span>
        </div>
      ),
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
      Header: t.film.coins,
      body: 'coin',
      Cell: ({ row }) => (
        <div className="userTableImage">
          <span>{row.coin || 0}</span>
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
      Header: t.film.viewVideo,
      body: 'video',
      Cell: ({ row }) => (
        <div className="action-button">
          <Button
            btnIcon={<TablerIcon name="eye" size={18} className="text-secondary" />}
            onClick={() => setViewVideo(row)}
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
        <div className="user-table real-user mb-3">
          <div className="user-table-top">
            <h5
              style={{
                fontWeight: '500',
                fontSize: '20px',
                marginBottom: '5px',
                marginTop: '5px',
              }}
            >
              {t.film.shortVideoTitle}
            </h5>
            <small className="text-muted">
              {t.film.totalEpisodesCount.replace('{count}', total)}
              {' '}
              {hasMore ? t.film.loadingMore : t.film.allLoaded}
            </small>
          </div>

          <DragDropContext
            onDragEnd={onDragEnd}
            onDragStart={() => setDragging(true)}
          >
            <Droppable droppableId="videos">
              {(provided) => (
                <div
                  className="primeMain table-custom"
                  {...provided.droppableProps}
                  ref={provided.innerRef}
                  data-rbd-droppable-id="videos"
                >
                  <table width="100%" className="primeTable text-center">
                    <thead style={{ zIndex: 1, position: 'sticky', top: 0 }}>
                      <tr className="text-black">
                        {columns.map((c, i) => (
                          <th className="text-nowrap" key={i}>
                            <div className="table-head">{c.Header}</div>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.length > 0 ? (
                        rows.map((row, index) => (
                          <Draggable
                            key={row._id}
                            draggableId={row._id}
                            index={index}
                            isDragDisabled={row.episodeNumber === 0}
                          >
                            {(prov, snapshot) => (
                              <tr
                                ref={prov.innerRef}
                                {...prov.draggableProps}
                                className={snapshot.isDragging ? 'dragging-row' : ''}
                                style={{
                                  ...prov.draggableProps.style,
                                  backgroundColor: snapshot.isDragging ? '#f5f5f5' : 'inherit',
                                  boxShadow: snapshot.isDragging
                                    ? '0 5px 15px rgba(0,0,0,0.3)'
                                    : 'none',
                                  transition: 'all 0.2s ease',
                                }}
                              >
                                {columns.map((c, i) => (
                                  <td key={i} {...(i === 0 ? prov.dragHandleProps : {})}>
                                    {c.Cell ? c.Cell({ row, index }) : row[c.body]}
                                  </td>
                                ))}
                              </tr>
                            )}
                          </Draggable>
                        ))
                      ) : (
                        <tr>
                          <td
                            colSpan={columns.length}
                            className="text-center"
                            style={{ borderBottom: 'none', padding: 20 }}
                          >
                            {t.common.noDataFound}
                          </td>
                        </tr>
                      )}
                      {provided.placeholder}
                    </tbody>
                  </table>
                </div>
              )}
            </Droppable>
          </DragDropContext>

          <div className="mt-3">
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

          {!hasMore && rows.length > 0 && (
            <div className="text-center my-3">
              <p className="text-muted">{t.film.noMoreEpisodes}</p>
            </div>
          )}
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
                      disabled
                      style={{ borderRadius: '5px', maxHeight: '200px' }}
                    >
                      <option value={movieSeriesId}>{seriesName || movieSeriesId}</option>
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
