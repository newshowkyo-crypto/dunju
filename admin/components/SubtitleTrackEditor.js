import { useState } from 'react';
import TablerIcon from './TablerIcon';
import { SUBTITLE_LOCALES, SUBTITLE_STATUS_OPTIONS } from '../lib/subtitleLocales';

// L38 字幕轨道录入器：语言 / 文件 / 状态 / 排序 / 删除。
// 两个后台剧集页（episodeList、ViewShortVideo）共用，避免两处各写一套口径。
//
// value/onChange 使用后端 subtitles 结构：{ language, url, label, status, sortOrder }
// uploadFile(file) 由页面注入，返回上传后的 URL 字符串或 null。

const isSubtitleFile = (name) => /\.(srt|vtt)$/i.test(String(name || ''));

const normalize = (list) =>
  (Array.isArray(list) ? list : []).map((track, index) => ({
    language: track.language || '',
    url: track.url || '',
    label: track.label || '',
    status: SUBTITLE_STATUS_OPTIONS.includes(track.status) ? track.status : 'done',
    sortOrder: Number.isFinite(Number(track.sortOrder)) ? Number(track.sortOrder) : index,
  }));

export default function SubtitleTrackEditor({ value, onChange, t, uploadFile, setUploading, uploadError }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const tracks = normalize(value);
  const film = t.film || {};

  const commit = (next) => { setFailed(false); onChange(normalize(next)); };

  const patch = (index, changes) => {
    commit(tracks.map((track, i) => (i === index ? { ...track, ...changes } : track)));
  };

  const remove = (index) => commit(tracks.filter((_, i) => i !== index));

  const move = (index, offset) => {
    const target = index + offset;
    if (target < 0 || target >= tracks.length) return;
    const next = [...tracks];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    commit(next);
  };

  const handlePick = async (index, file) => {
    if (!file || busy) return;
    setFailed(false);
    if (!isSubtitleFile(file.name)) {
      setFailed(true);
      return;
    }
    setUploading?.(true);
    setBusy(true);
    try {
      const url = await uploadFile(file);
      if (url) {
        const locale = SUBTITLE_LOCALES.find((l) => l.code === tracks[index].language);
        patch(index, {
          url,
          status: 'done',
          label: tracks[index].label || (locale ? locale.name : ''),
        });
      } else {
        setFailed(true);
      }
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
      setUploading?.(false);
    }
  };

  const add = () => {
    commit([
      ...tracks,
      { language: '', url: '', label: '', status: 'done', sortOrder: tracks.length },
    ]);
  };

  return (
    <fieldset className="mt-2 subtitle-fields" disabled={busy}>
      {failed && <p role="alert" className="episode-form-error">{uploadError}</p>}
      {busy && <p role="status">{film.subtitleUploading}</p>}
      <label className="m-0 mb-2">{film.subtitleTracks || 'Subtitle tracks'}</label>
      {tracks.length === 0 ? (
        <p className="m-0 mb-2 text-muted" style={{ fontSize: 12 }}>
          {film.noSubtitles || 'No subtitle yet'}
        </p>
      ) : null}

      {tracks.map((track, index) => {
        const locale = SUBTITLE_LOCALES.find((l) => l.code === track.language);
        return (
          <div
            className="d-flex flex-wrap align-items-start gap-2 mb-2 p-2 rounded-2"
            key={`${index}-${track.language}`}
            style={{ background: 'rgba(0,0,0,0.03)' }}
          >
            <div style={{ minWidth: 150 }}>
              <select
                className="form-select py-1"
                value={track.language}
                onChange={(e) => {
                  const code = e.target.value;
                  const picked = SUBTITLE_LOCALES.find((l) => l.code === code);
                  patch(index, {
                    language: code,
                    label: picked ? picked.name : track.label,
                  });
                }}
                style={{ borderRadius: '5px' }}
                aria-label={film.subtitleLanguage || 'Subtitle language'}
              >
                <option value="">{film.selectSubtitleLanguage || 'Select language...'}</option>
                {SUBTITLE_LOCALES.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.name}（{l.tag}）
                  </option>
                ))}
              </select>
            </div>

            <div style={{ minWidth: 200 }}>
              <input
                type="file"
                className="form-control form-control-sm"
                accept=".srt,.vtt"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handlePick(index, file);
                  e.target.value = '';
                }}
                aria-label={film.subtitleFile || 'Subtitle file'}
              />
              {track.url ? (
                <p className="m-0 mt-1 text-muted text-break" style={{ fontSize: 12 }}>
                  {track.url}
                </p>
              ) : (
                <p className="m-0 mt-1 text-muted" style={{ fontSize: 12 }}>
                  {track.status === 'processing'
                    ? film.subtitleUploading || 'Uploading...'
                    : film.subtitleUrlHint || 'Upload .srt / .vtt to fill URL'}
                </p>
              )}
            </div>

            <div style={{ minWidth: 110 }}>
              <select
                className="form-select py-1"
                value={track.status}
                onChange={(e) => patch(index, { status: e.target.value })}
                style={{ borderRadius: '5px' }}
                aria-label={film.subtitleStatus || 'Subtitle status'}
              >
                {SUBTITLE_STATUS_OPTIONS.map((status) => (
                  <option key={status} value={status}>
                    {film[`status${status.charAt(0).toUpperCase()}${status.slice(1)}`] || status}
                  </option>
                ))}
              </select>
            </div>

            <div className="d-flex align-items-center gap-1">
              <ButtonIcon
                name="arrow-up"
                label={film.moveUp || 'Move up'}
                onClick={() => move(index, -1)}
                disabled={index === 0}
              />
              <ButtonIcon
                name="arrow-down"
                label={film.moveDown || 'Move down'}
                onClick={() => move(index, 1)}
                disabled={index === tracks.length - 1}
              />
              <ButtonIcon name="trash" label={film.removeSubtitle || 'Remove'} onClick={() => remove(index)} />
            </div>

            <div className="ms-auto">
              <span className="badge text-bg-light">
                {(locale ? locale.name : track.language || '-')} · #{index + 1}
              </span>
            </div>
          </div>
        );
      })}

      <button type="button" className="themeBtn text-center" onClick={add}>
        <TablerIcon name="plus" size={18} className="me-1" />
        {film.addSubtitle || 'Add subtitle'}
      </button>
    </fieldset>
  );
}

function ButtonIcon({ name, label, onClick, disabled }) {
  return (
    <button
      type="button"
      className="btn btn-sm btn-light"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
    >
      <TablerIcon name={name} size={16} />
    </button>
  );
}
