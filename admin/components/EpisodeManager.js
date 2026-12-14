import { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import Link from 'next/link';
import { DragDropContext, Droppable, Draggable } from '@hello-pangea/dnd';
import Layout from './Layout';
import Pagination from './Pagination';
import Modal from './Modal';
import Switch from './Switch';
import Input from './Input';
import Button from './Button';
import { api, API_BASE_URL } from '../lib/api';
import { i18n, uiText, uiCopy, operatorLocale } from '../lib/i18n';
import SubtitleTrackEditor from './SubtitleTrackEditor';
import { rowToSubtitleTracks, subtitleSummary } from '../lib/subtitleTracks';
import useLang from '../lib/useLang';
import { toast } from './Toast';

const labels = {
  zh: {
    invalidPoster: '缩略图上传失败。请检查图片格式、扩展名和文件大小。', invalidVideo: '视频上传失败，请检查文件格式、大小和网络连接。', invalidSub: '字幕上传失败，请检查 SRT 或 VTT 文件。',
    pending: '等待转码', processing: '正在转码', failed: '转码失败', succeeded: '转码完成', untracked: '无转码记录',
    skipped: '未提交转码', saved: '剧集已保存', published: '已发布画质', attempts: '已尝试',
    retry: '重试', enqueue: '提交转码', retryJob: '重新转码', recover: '请核对源文件，再提交转码。无需重复创建剧集。',
    loading: '正在读取剧集…', error: '无法读取剧集，请检查网络和权限。', sourceError: '预览不可用，请核对视频来源和权限。',
    refresh: '刷新状态', locked: '已锁定', free: '未锁定', select: '选择影片', choose: '请先选择要管理的影片。',
    noSource: '无视频', drag: '拖动排序', search: '搜索', placeholder: '按所属影片名称搜索', back: '返回影片列表',
    trackError: '请补全字幕语言和文件，确保语言不重复，并等待上传完成。',
    failedAction: '操作未确认，请刷新列表后核对。', seriesError: '无法读取影片选项', duration: '秒', number: '第 {n} 集',
  },
  en: {
    invalidPoster: 'Thumbnail upload failed. Check the image format, extension and size.', invalidVideo: 'Video upload failed. Check the format, size and connection.', invalidSub: 'Subtitle upload failed. Check the SRT or VTT file.',
    pending: 'Queued', processing: 'Transcoding', failed: 'Transcode failed', succeeded: 'Transcoded', untracked: 'No job recorded',
    skipped: 'Not queued', saved: 'Episode saved', published: 'Published qualities', attempts: 'Attempts',
    retry: 'Retry', enqueue: 'Queue video', retryJob: 'Retry transcode', recover: 'Check the source and retry. The episode is already saved.',
    loading: 'Loading episodes…', error: 'Could not load episodes. Check your connection and access.', sourceError: 'Cannot preview. Check the source and access.',
    refresh: 'Refresh status', locked: 'Locked', free: 'Unlocked', select: 'Select a title', choose: 'Choose a title to manage its episodes.',
    noSource: 'No video', drag: 'Reorder', search: 'Search', placeholder: 'Search by title', back: 'Back to titles',
    trackError: 'Choose a unique language and file for each track, then wait for uploads to finish.',
    failedAction: 'Could not confirm the change. Refresh to verify.', seriesError: 'Could not load titles', duration: 's', number: 'Episode {n}',
  },
};

function fileUrl(path) {
  if (!path) return '';
  return /^https?:\/\//i.test(path) ? path : API_BASE_URL + path;
}

function MediaPreview({ row, c, t, close }) {
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!row) return;
    let active = true;
    setSrc('');
    setFailed(false);
    if (/^https?:\/\//i.test(row.videoUrl)) setSrc(row.videoUrl);
    else api.post('/api/admin/shortVideo/' + row._id + '/preview', {}).then((res) => {
      if (!active) return;
      if (!res.status || !res.data?.url) throw new Error();
      setSrc(fileUrl(res.data.url));
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [row, attempt]);
  return <Modal open={!!row} onClose={close} title={t.film.viewVideo}
    footer={<div className="report-actions"><button onClick={close}>{t.common.close}</button></div>}>
    {failed ? <div className="ops-feedback" role="alert">{c.sourceError}
      <button onClick={() => retry(attempt + 1)}>{c.retry}</button></div>
      : src && row ? <video controls playsInline className="episode-preview" src={src} onError={() => setFailed(true)} />
        : <div role="status">{c.loading}</div>}
  </Modal>;
}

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


export default function EpisodeManager({ seriesOnly = false }) {
  const router = useRouter();
  const seriesId = seriesOnly ? router.query.movieSeriesId || '' : '';
  const [lang, setLang] = useLang('zh');
  const t = i18n[lang];
  const c = uiCopy(lang, labels);
  const [term, setTerm] = useState('');
  const [version, refresh] = useState(0);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [seriesFailed, setSeriesFailed] = useState(false);
  const [saved, setSaved] = useState(null);
  const [seriesOptions, setSeriesOptions] = useState([]);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [errors, setErrors] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const [uploadingTrack, setUploadingTrack] = useState(false);
  const [formError, setFormError] = useState('');
  useEffect(() => { setFormError(''); }, [open]);
  const [viewVideo, setViewVideo] = useState(null);

  const failedOnly = !seriesOnly && router.query.transcode === 'failed';
  const search = !seriesOnly && typeof router.query.search === 'string' ? router.query.search.slice(0, 80) : '';
  const page = Math.max(1, parseInt(router.query.page, 10) || 1);
  const size = [5, 10, 15, 20].includes(Number(router.query.size)) ? Number(router.query.size) : 20;
  const navigate = ({ transcode = failedOnly, ...changes }) => {
    const query = { page: 1, size, ...(seriesOnly ? { movieSeriesId: seriesId } : { search }), ...changes };
    if (transcode) query.transcode = 'failed';
    return router.push({ pathname: router.pathname, query }, undefined, { shallow: true });
  };
  const endpoint = seriesOnly ? 'retrieveMovieSeriesVideoData' : 'fetchShortVideos';
  const url = '/api/admin/shortVideo/' + endpoint + '?' + new URLSearchParams({
    start: page, limit: size, movieSeriesId: seriesId, search,
    ...(failedOnly ? { transcode: 'failed' } : {}),
  });
  const key = url + '#' + version;
  const current = result?.key === key ? result : null;
  const rows = current?.rows || [];
  const total = current?.total || 0;
  const title = seriesOptions.find((s) => s._id === seriesId)?.name || rows[0]?.movieSeries?.name || '';
  const load = () => refresh((n) => n + 1);
  useEffect(() => setTerm(search), [search]);
  useEffect(() => {
    if (!router.isReady || (seriesOnly && !seriesId)) return;
    let active = true;
    api.get(url).then((res) => {
      if (!active) return;
      if (!res?.status || !Array.isArray(res.data)) throw new Error();
      const last = Math.max(1, Math.ceil(res.total / size));
      if (page > last) {
        router.replace({ pathname: router.pathname, query: { ...router.query, page: last } }, undefined, { shallow: true });
        return;
      }
      setResult({ key, rows: res.data, total: res.total });
    }).catch(() => { if (active) setResult({ key, failed: true }); });
    return () => { active = false; };
  }, [router.isReady, key, url, page, size, seriesId, seriesOnly]);

  const loadSeries = () => {
    setSeriesFailed(false);
    api.get('/api/admin/movieSeries/getAll').then((res) => {
      if (!res?.status || !Array.isArray(res.data)) throw new Error();
      setSeriesOptions(res.data);
    }).catch(() => setSeriesFailed(true));
  };
  useEffect(loadSeries, []);
  useEffect(() => () => { if (form.thumbnailPreview) URL.revokeObjectURL(form.thumbnailPreview); }, [form.thumbnailPreview]);
  useEffect(() => {
    if (seriesId && router.query.type === 'add') {
      setEditing(null);
      setForm({ ...EMPTY_FORM, movieSeriesId: seriesId });
      setOpen(true);
      const { type, ...query } = router.query;
      router.replace({ pathname: router.pathname, query }, undefined, { shallow: true });
    }
  }, [seriesId, router.query.type]);

  const set = (key, value) => {
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((e) => ({ ...e, [key]: '' }));
  };

  const openAdd = () => {
    setEditing(null);
    setForm({ ...EMPTY_FORM, movieSeriesId: seriesId });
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
    if (!form.movieSeriesId) e.movieSeriesId = c.select;
    if (form.episodeNumber === '' || !Number.isInteger(Number(form.episodeNumber)) || Number(form.episodeNumber) < 0) {
      e.episodeNumber = t.film.pleaseEnterEpisodeNumber;
    }
    if (!form.videoFile && !form.videoUrl) e.video = t.film.pleaseUploadVideo;
    if (form.coin === '' || form.coin == null || !Number.isInteger(Number(form.coin)) || Number(form.coin) < 0) {
      e.coin = t.film.pleaseEnterValidCoin;
    }
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const uploadFile = async (file, folder) => {
    const fd = new FormData();
    fd.append('folderStructure', folder);
    if (folder === 'LumeDrama/admin/episodeVideo') fd.append('purpose', 'episode-source');
    fd.append('keyName', file.name);
    fd.append('content', file);
    const res = await api.upload('/api/admin/file/upload-file', fd);
    if (res.status && (res.url || (res.data && res.data.url))) {
      return res.url || res.data.url;
    }
    return null;
  };

  const handleSave = async () => {
    if (submitting || uploadingTrack || !validate()) return;
    setFormError('');
    if (form.subtitles.some((track) => !track.language || !track.url || track.status === 'processing') ||
        new Set(form.subtitles.map((track) => track.language)).size !== form.subtitles.length) {
      setFormError(c.trackError);
      return;
    }
    setSubmitting(true);
    let stage = '';
    try {
      let thumbnail = form.thumbnailUrl;
      if (form.thumbnailFile) {
        stage = c.invalidPoster;
        const url = await uploadFile(form.thumbnailFile, 'LumeDrama/admin/episodeImage');
        if (!url) throw new Error();
        thumbnail = url;
        setForm((f) => ({ ...f, thumbnailFile: null, thumbnailUrl: url }));
      }
      let video = form.videoUrl;
      if (form.videoFile) {
        stage = c.invalidVideo;
        const url = await uploadFile(form.videoFile, 'LumeDrama/admin/episodeVideo');
        if (!url) throw new Error();
        video = url;
        setForm((f) => ({ ...f, videoFile: null, videoUrl: url }));
      }
      stage = '';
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
        setSaved({ id: res.data._id, status: res.data.transcode?.status || 'untracked' });
        toast.success(c.saved);
        setOpen(false);
        load();
      } else {
        setFormError(res.message || t.film.anErrorOccurred);
      }
    } catch (err) {
      setFormError(stage || c.failedAction);
    } finally {
      setSubmitting(false);
    }
  };

  const perform = async (request, message) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await request();
      if (!res?.status) throw new Error();
      if (message) toast.success(message);
    } catch {
      toast.error(c.failedAction);
    } finally {
      setBusy(false);
      setSaved(null);
      load();
    }
  };
  const remove = (row) => {
    if (!window.confirm(row.movieSeries?.name + ' · ' + row.episodeNumber + '\n' + t.common.areYouSure)) return;
    const params = new URLSearchParams({ shortVideoId: row._id, movieSeriesId: row.movieSeries?._id || '' });
    perform(() => api.del('/api/admin/shortVideo/removeShortMedia?' + params));
  };
  const onDragEnd = ({ source, destination }) => {
    if (!destination || source.index === destination.index) return;
    const row = rows[source.index];
    if (!row || !row.episodeNumber || rows[destination.index]?.episodeNumber === 0) {
      toast.error(t.film.trailerCannotBeMoved);
      return;
    }
    const params = new URLSearchParams({
      movieSeriesId: seriesId, shortVideoId: row._id, newEpisodePosition: (page - 1) * size + destination.index,
    });
    perform(() => api.patch('/api/admin/shortVideo/editShortVideo?' + params), t.film.positionUpdated);
  };

  const item = (row, drag) => {
    const job = row.transcode || { status: 'untracked' };
    const summary = subtitleSummary(row);
    const number = row.episodeNumber ? c.number.replace('{n}', row.episodeNumber) : t.film.trailer;
    const series = row.movieSeries;
    const poster = fileUrl(row.thumbnail || row.videoImage);
    const playable = !!row.videoUrl;
    return (
      <article key={row._id} ref={drag?.innerRef} {...drag?.draggableProps}>
        {seriesOnly && (row.episodeNumber ? <span className="episode-grip" {...drag?.dragHandleProps}
          aria-label={c.drag + ' · ' + number}><i className="bi bi-grip-vertical" /></span> : <span />)}
        <button className="episode-poster" type="button" disabled={!playable} onClick={() => setViewVideo(row)}
          aria-label={(playable ? t.film.viewVideo : c.noSource) + ' · ' + number}>
          {poster && <img src={poster} alt="" loading="lazy" onError={(e) => { e.currentTarget.hidden = true; }} />}
          <i className={playable ? 'bi bi-play-circle-fill' : 'bi bi-camera-video-off'} />
        </button>
        <div className="episode-meta">
          <h2>{seriesOnly || !series?._id ? number : <Link href={'/ViewShortVideo?movieSeriesId=' + series._id}>
            {series.name} · {number}
          </Link>}</h2>
          <p>{row.duration || 0} {c.duration} · {row.isLocked ? c.locked : c.free} · {row.coin || 0} {t.film.coin}</p>
          {summary && <p><i className="bi bi-badge-cc" /> {summary}</p>}
          <time>{new Date(row.createdAt || row.releaseDate).toLocaleDateString(operatorLocale(lang))}</time>
        </div>
        <div className="episode-job">
          <strong className={'job-' + job.status}>{c[job.status] || c.untracked}</strong>
          {job.attempts > 0 && <small>{c.attempts} · {job.attempts}</small>}
          {job.published > 0 && <small>{c.published} · {job.published}</small>}
          {playable && ['failed', 'untracked'].includes(job.status) && (
            <button disabled={busy} onClick={() => perform(() => api.post('/api/admin/shortVideo/' + row._id + '/retryTranscode', {}))}>
              {job.status === 'failed' ? c.retryJob : c.enqueue}
            </button>
          )}
        </div>
        <div className="catalog-actions">
          <button onClick={() => openEdit(row)} disabled={busy}>{t.common.edit}</button>
          <button className="catalog-remove" disabled={busy} onClick={() => remove(row)}
            aria-label={t.common.delete + ' · ' + number} title={t.common.delete}><i className="bi bi-trash3" /></button>
        </div>
      </article>
    );
  };

  return (
    <Layout t={t} lang={lang} setLang={setLang}>
      <header className={seriesOnly ? 'ops-heading episode-series-heading' : 'ops-heading'}>
        <h1>{seriesOnly && title ? title : t.film.episodeList}</h1>
        <div className="catalog-actions">
          {seriesOnly && <Link href="/filmList">{c.back}</Link>}
          <button aria-label={c.refresh} disabled={busy} onClick={() => { setSaved(null); load(); }}>
            <i className="bi bi-arrow-clockwise" />
          </button>
          <button className="catalog-primary" onClick={openAdd} disabled={seriesOnly && !seriesId}>+ {t.film.new}</button>
        </div>
      </header>
      {saved && <p className="episode-receipt" role="status">
        {c.saved} · {c[saved.status]} {saved.status === 'failed' && c.recover}
      </p>}
      <section className={'episode-list' + (seriesOnly ? ' episode-order' : '')}>
        <div className="catalog-toolbar">
          {seriesOnly ? <strong>{t.film.shortVideoTitle}</strong>
            : <form role="search" onSubmit={(e) => { e.preventDefault(); navigate({ search: term.trim() }); }}>
              <input type="search" aria-label={c.placeholder} placeholder={c.placeholder} maxLength={80} value={term}
                onChange={(e) => setTerm(e.target.value)} />
              <button>{c.search}</button>
            </form>}
          {!seriesOnly && <button className="episode-fail-filter" type="button" aria-pressed={failedOnly}
            onClick={() => navigate({ transcode: !failedOnly })}>
            <i className={'bi bi-' + (failedOnly ? 'check-square' : 'square')} aria-hidden="true" />
            {uiText(lang, '只看转码失败', 'Failed transcodes only')}
          </button>}
          {current && !current.failed && <span>{t.film.totalEpisodesCount.replace('{count}', total)}</span>}
        </div>
        {seriesOnly && router.isReady && !seriesId ? <p className="ops-feedback">{c.choose}</p>
          : !current ? <p role="status" className="ops-feedback">{c.loading}</p>
          : current.failed ? <div role="alert" className="ops-feedback">{c.error}<button onClick={load}>{c.retry}</button></div>
          : !rows.length ? <p role="status" className="ops-feedback">
            {search ? (uiText(lang, '没有符合筛选条件的剧集', 'No episodes match your filters'))
              : failedOnly ? (uiText(lang, '当前没有转码失败的剧集', 'No failed transcodes')) : t.common.noDataFound}
          </p>
          : !seriesOnly ? rows.map((row) => item(row))
          : <DragDropContext onDragEnd={onDragEnd}>
            <Droppable droppableId="videos">{(provided) => (
              <div ref={provided.innerRef} {...provided.droppableProps}>
                {rows.map((row, i) => (
                  <Draggable key={row._id} draggableId={row._id} index={i} isDragDisabled={!row.episodeNumber || busy}>
                    {(drag) => item(row, drag)}
                  </Draggable>
                ))}
                {provided.placeholder}
              </div>
            )}</Droppable>
          </DragDropContext>}
        <Pagination total={total} rowsPerPage={size} activePage={page} lang={lang}
          onPageChange={(n) => navigate({ page: n })} onRowsPerPageChange={(n) => navigate({ size: n })} />
      </section>

      <Modal
        open={open}
        onClose={() => { if (!submitting && !uploadingTrack) setOpen(false); }}
        title={editing ? t.film.editEpisodeList : t.film.addEpisodeList}
        footer={
          <div className="m-3">
            {formError && <p role="alert" className="episode-form-error">{formError}</p>}
            <div className="d-flex justify-content-end">
            <Button
              btnName={t.common.close}
              newClass="close-model-btn"
              disabled={submitting || uploadingTrack}
              onClick={() => setOpen(false)}
            />
            <Button
              btnName={submitting ? t.film.submitting : t.common.submit}
              type="button"
              newClass="submit-btn"
              disabled={submitting || uploadingTrack}
              style={{
                borderRadius: '0.5rem',
                width: submitting ? '120px' : '80px',
                marginLeft: 10,
              }}
              onClick={handleSave}
            />
            </div>
          </div>
        }
      >
        <form className="catalog-form" onSubmit={(e) => e.preventDefault()}>
          {seriesFailed && <div role="alert" className="ops-feedback">{c.seriesError}<button type="button" onClick={loadSeries}>{c.retry}</button></div>}
          <fieldset disabled={submitting} className="row sound-add-box">
            <div className="mt-2">
              <div className="selector-custom">
                <label htmlFor="movieSeriesId" className="label-selector-custom m-0">
                  {t.film.filmListLabel}
                </label>
                <div style={{ minWidth: 120 }} className="form-group">
                  <div className="form-outline w-100">
                    <select
                      id="movieSeriesId"
                      disabled={seriesOnly}
                      className="form-select py-2 text-capitalize"
                      value={form.movieSeriesId}
                      onChange={(e) => {
                        set('movieSeriesId', e.target.value);
                        setErrors((er) => ({ ...er, movieSeriesId: '' }));
                      }}
                      style={{ borderRadius: '5px', maxHeight: '200px' }}
                    >
                      <option value="" disabled>
                        {c.select}
                      </option>
                      {form.movieSeriesId && !seriesOptions.some((s) => s._id === form.movieSeriesId) &&
                        <option value={form.movieSeriesId}>{title || editing?.movieSeries?.name || form.movieSeriesId}</option>}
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
                  name="episodePoster" accept="image/*"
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
                  name="episodeVideo" accept="video/*"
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
                    {form.videoUrl.split('/').pop().split('?')[0]}
                  </p>
                ) : null}
              </div>
            </div>

            <SubtitleTrackEditor
              setUploading={setUploadingTrack}
              uploadError={c.invalidSub}
              value={form.subtitles}
              onChange={(next) => set('subtitles', next)}
              t={t}
              uploadFile={(file) => uploadFile(file, 'LumeDrama/admin/subtitles')}
            />
          </fieldset>
        </form>
      </Modal>
      {viewVideo && <MediaPreview row={viewVideo} c={c} t={t} close={() => setViewVideo(null)} />}
    </Layout>
  );
}
