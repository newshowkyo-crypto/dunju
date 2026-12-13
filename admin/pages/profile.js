import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import Layout from '../components/Layout';
import { api, API_BASE_URL } from '../lib/api';
import { i18n } from '../lib/i18n';
import useLang from '../lib/useLang';

const fallback = '/media/defaultImage.23e7bd5e.png';

export default function Profile() {
  const [lang, setLang] = useLang();
  const t = i18n[lang];
  const zh = lang === 'zh';
  const tr = (cn, en) => zh ? cn : en;
  const [saved, setSaved] = useState(null);
  const [draft, setDraft] = useState({});
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState('');
  const [feedback, setFeedback] = useState(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const pending = useRef(false);
  const upload = useRef(null);
  const dirty = !!file || !!saved && (saved.name !== draft.name || saved.email !== draft.email);
  const image = saved?.image;
  const avatar = !image ? fallback : image.startsWith('http') ? image : API_BASE_URL + image;

  useEffect(() => {
    let active = true;
    setFailed(false);
    api.get('/api/admin/admin/getProfile').then((res) => {
      if (!active) return;
      if (!res.status || !res.data?._id) throw new Error();
      setSaved(res.data);
      setDraft(res.data);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [attempt]);

  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const reset = () => {
    setDraft(saved);
    setFile(null);
    setFeedback(null);
  };
  const warn = (message) => setFeedback({ error: true, message });
  function select(e) {
    const next = e.target.files?.[0];
    e.target.value = '';
    if (!next) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(next.type)) {
      return warn(tr('请选择 PNG、JPG 或 WebP 图片。', 'Select a PNG, JPG or WebP image.'));
    }
    upload.current = null;
    setFile(next);
    setFeedback(null);
  }

  async function save(e) {
    e.preventDefault();
    if (!dirty || pending.current) return;
    const email = draft.email.trim().toLowerCase();
    const name = draft.name.trim();
    const patch = {};
    if (!name) return warn(tr('请填写姓名。', 'Enter your name.'));
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return warn(tr('请检查邮箱格式。', 'Check your email address.'));
    if (name !== saved.name) patch.name = name;
    if (email !== saved.email) {
      if (!window.confirm(tr('新邮箱将用于登录和密码找回，旧的重置链接将失效。确认继续？', 'The new email will be used for login and recovery. Old reset links will expire. Continue?'))) return;
      patch.email = email;
    }
    pending.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      if (file && !upload.current) {
        const body = new FormData();
        body.append('folderStructure', 'LumeDrama/admin/adminImage');
        body.append('keyName', file.name);
        body.append('content', file);
        const result = await api.upload('/api/admin/file/upload-file', body);
        if (!result.status || !result.data?.url) return warn(tr('头像上传失败，请重试。', 'Avatar upload failed. Try again.'));
        upload.current = result.data.url;
      }
      if (file) patch.image = upload.current;
      const res = await api.put('/api/admin/admin/updateProfile', patch);
      if (!res.status || !res.data?._id) {
        return warn(tr('资料未能确认保存。请核实邮箱是否可用，或刷新后重试。', 'Could not confirm the update. Check the email or refresh and try again.'));
      }
      setSaved(res.data);
      setDraft(res.data);
      setFile(null);
      upload.current = null;
      setFeedback({ message: tr('个人资料已更新', 'Profile updated') });
    } catch {
      warn(tr('连接中断，未收到确认。请核对资料后重试。', 'Connection interrupted. Check the details before retrying.'));
    } finally {
      setBusy(false);
      pending.current = false;
    }
  }

  function field(key, label, type, autoComplete) {
    return (
      <label className="cfg-input">
        <span>{label}</span>
        <input required type={type} autoComplete={autoComplete} name={key} maxLength={type === 'email' ? 200 : undefined}
          value={draft[key] || ''} onChange={(e) => {
            setDraft({ ...draft, [key]: e.target.value });
            setFeedback(null);
          }} />
      </label>
    );
  }
  return (
    <Layout t={t} lang={lang} setLang={setLang}>
      <div className="ops-heading"><h1>{t.sidebar.profile}</h1></div>
      {failed ? <div className="ops-table-state" role="alert">
        {tr('个人资料读取失败', 'Could not load profile')}
        <button type="button" className="ops-primary" onClick={() => setAttempt((n) => n + 1)}>{tr('重试', 'Retry')}</button>
      </div> : !saved ? <p role="status">{tr('加载中…', 'Loading…')}</p> : (
        <form onSubmit={save} className="cfg-form ops-self">
          <fieldset disabled={busy}>
            <section className="cfg-group">
              <div className="ops-profile-head">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={file && preview ? preview : avatar} alt="" width="76" height="76"
                  onError={(e) => { if (!e.currentTarget.src.endsWith(fallback)) e.currentTarget.src = fallback; }} />
                <div>
                  <h2>{saved.name || saved.email}</h2>
                  <p>{tr('运营管理员', 'Administrator')} · {file ? tr('头像预览，保存后生效', 'Preview, save to apply') : 'PNG / JPG / WebP'}</p>
                </div>
                <label className="reward-action">
                  {tr('更换头像', 'Change avatar')}
                  <input type="file" name="image" className="visually-hidden" accept="image/png,image/jpeg,image/webp" onChange={select} />
                </label>
              </div>
              <div className="cfg-fields">
                {field('name', t.profile.name, 'text', 'name')}
                {field('email', t.profile.email, 'email', 'email')}
              </div>
            </section>
            <section className="cfg-group reward-line">
              <div>
                <h2>{tr('登录密码', 'Sign-in password')}</h2>
                <p>{tr('改密需要验证当前密码。修改后需要重新登录。', 'Verify the current password first. Sign in again after the change.')}</p>
              </div>
              <Link className="reward-action" href="/changePassword" onClick={(e) => {
                if (busy || (dirty && !window.confirm(tr('放弃未保存的修改？', 'Discard unsaved changes?')))) e.preventDefault();
              }}>{t.profile.changePassword}</Link>
            </section>
          </fieldset>
          <div className="cfg-actions" data-active={dirty || !!feedback}>
            <span role={feedback?.error ? 'alert' : 'status'}>
              {busy ? tr('保存中…', 'Saving…') : feedback?.message || (dirty && tr('有未保存的更改', 'Unsaved changes'))}
            </span>
            <button type="button" disabled={!dirty || busy} onClick={reset}>{tr('撤销', 'Discard')}</button>
            <button type="submit" className="ops-primary" disabled={!dirty || busy}>{tr('保存资料', 'Save profile')}</button>
          </div>
        </form>
      )}
    </Layout>
  );
}
