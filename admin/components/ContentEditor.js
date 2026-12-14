import { uiText } from '../lib/i18n';
import { useState } from 'react';
import { api } from '../lib/api';
import { LOCALE_TAGS, LOCALE_LABELS } from '../lib/locales';

const endpoint = '/api/admin/contentpage';
const slugFor = (row) => row.slug || row.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const pathFor = (slug) => slug.startsWith('fandom-') ? '/fandom/' + slug.slice(7) : '/content/' + slug;

export default function ContentEditor({ lang, busy, setBusy, rows, setRows, draft, setDraft, discard, reload, primary }) {
  const tr = (cn, en) => uiText(lang, cn, en);
  const [prefix, setPrefix] = useState('');
  const [editing, setEditing] = useState(null);
  const [locale, setLocale] = useState(primary);
  const [preview, setPreview] = useState(null);
  const [message, setMessage] = useState(null);
  const [filter, setFilter] = useState('');
  const values = { ...editing, ...draft };
  const dirty = Object.keys(draft).length > 0;
  const open = (row) => {
    if (busy || !discard()) return;
    setDraft({});
    setLocale(primary);
    setPreview(null);
    setMessage(null);
    setPrefix(row && slugFor(row).startsWith('fandom-') ? 'fandom-' : '');
    setEditing(row && {
      _id: row._id, updatedAt: row.updatedAt, slug: slugFor(row),
      isActive: !!row.isActive, sortOrder: row.sortOrder ?? 0,
      titleLocalized: { [primary]: row.title || '', ...row.titleLocalized },
      descriptionLocalized: { [primary]: row.description || '', ...row.descriptionLocalized },
    });
  };
  const change = (patch) => {
    setMessage(null);
    setPreview(null);
    setDraft((prev) => ({ ...prev, ...patch }));
  };
  const updateText = (field, value) => change({ [field]: { ...values[field], [locale]: value } });
  const issue = (text) => setMessage({ error: true, text });

  const submit = async (view) => {
    if (busy) return;
    if (!editing._id && !prefix && values.slug.startsWith('fandom-')) {
      return issue(tr('fandom- 是专题的保留前缀，请更换帮助页地址。', 'The fandom- prefix is reserved for articles. Choose a different help page URL.'));
    }
    const missing = LOCALE_TAGS.find((tag) => {
      const title = values.titleLocalized[tag]?.trim();
      const html = values.descriptionLocalized[tag]?.trim();
      return tag === primary ? !title || !html : Boolean(title) !== Boolean(html);
    });
    if (missing || values.sortOrder === '') {
      if (missing) {
        setPreview(null);
        setLocale(missing);
      }
      return issue(missing ? LOCALE_LABELS[missing] + tr(' 需要同时填写标题和正文。', ' requires both title and body.')
        : tr('请填写排序。', 'Enter a display order.'));
    }
    if (!view && (values.isActive || editing.isActive) && !window.confirm(values.isActive
      ? tr('保存后立即对用户可见，确认发布？', 'Publish these changes now?')
      : tr('下架后读者将无法查看这篇内容，确认下架？', 'Remove this page from the public site?'))) return;
    setBusy(true);
    setMessage(null);
    let submitted = false;
    try {
      const result = view ? await api.post(endpoint + '/preview', { ...values, locale })
        : values._id ? await api.put(endpoint + '/' + values._id, values) : await api.post(endpoint, values);
      if (!result.status) {
        if (result.code === 'DUPLICATE_SLUG') return issue(tr('地址已使用，请换一个。', 'This address is already taken.'));
        if (result.code === 'VERSION_CONFLICT') return issue(tr('其他人已更新。请复制要保留的文字，返回列表并刷新。', 'A newer version exists. Copy your changes, then return to the list and refresh.'));
        if (result.code === 'INVALID_PAGE') return issue(tr('请检查地址、标题及正文，正文需要包含可读文字。', 'Check the address, title and readable body text.'));
        throw Error();
      }
      if (view) return setPreview(result.data);
      submitted = true;
      const current = await api.get(endpoint);
      const saved = current.data?.find((row) => row._id === result.data._id);
      if (!saved || saved.updatedAt !== result.data.updatedAt || saved.isActive !== values.isActive) throw Error();
      setRows(current.data);
      setDraft({});
      setEditing(null);
      setFilter('');
      setMessage({ text: saved.title + ' · ' + (saved.isActive ? tr('已发布', 'Published') : tr('已保存，未发布', 'Saved privately')) });
    } catch {
      issue(submitted ? tr('已提交。请刷新核对最新内容。', 'Submitted. Refresh to verify the result.')
        : tr('操作失败，请检查网络后重试。', 'Check your connection and retry.'));
    } finally {
      setBusy(false);
    }
  };
  const published = tr('已发布', 'Published');
  const hidden = tr('未发布', 'Unpublished');
  const help = tr('帮助页', 'Help page');
  const article = tr('专题', 'Article');
  const previewTitle = tr('阅读预览', 'Reader preview');
  if (!editing) {
    const filtered = rows.filter((row) => (row.title + ' ' + slugFor(row)).toLowerCase().includes(filter.toLowerCase().trim()));
    return <section className="cfg-group cms-manage">
      <header>
        <div><h2>{tr('帮助与专题', 'Help & articles')} · {rows.filter((r) => r.isActive).length} / {rows.length} {published}</h2>
          <p>{tr('帮助页出现在页脚，专题收录在专题列表。排序值越小越靠前。', 'Help pages appear in the footer. Articles appear in the reading list. Lower numbers come first.')}</p>
        </div>
        <button className="ops-primary" onClick={() => open({ name: '' })}>＋ {tr('新建内容', 'New page')}</button>
      </header>
      <div className="cms-tools">
        <input type="search" aria-label={tr('搜索内容', 'Search pages')} placeholder={tr('按标题或地址搜索', 'Search by title or address')}
          value={filter} onChange={(e) => setFilter(e.target.value)} />
        <button onClick={reload}>{tr('刷新', 'Refresh')}</button>
      </div>
      {message && <p role="status">{message.text}</p>}
      {!filtered.length && <p role="status">{tr('暂无匹配内容', 'No matching pages')}</p>}
      {filtered.map((row) => <div className="cms-entry" key={row._id}>
        <div><strong>{row.title}</strong><small>{pathFor(slugFor(row))}</small></div>
        <span data-live={!!row.isActive}>{row.isActive ? published : hidden}</span>
        <button onClick={() => open(row)} aria-label={tr('编辑', 'Edit') + ' · ' + row.title}>{tr('编辑', 'Edit')}</button>
      </div>)}
    </section>;
  }

  const action = values.isActive ? tr('保存并发布', 'Save & publish') :
    editing.isActive ? tr('保存并下架', 'Save & unpublish') : tr('存为草稿', 'Save draft');
  return <form className="cfg-form cms-manage" onSubmit={(e) => { e.preventDefault(); submit(false); }}>
    <fieldset disabled={busy}>
      <section className="cfg-group">
        <header>
          <h2>{editing._id ? pathFor(values.slug) : tr('新建内容', 'New page')}</h2>
          <button type="button" onClick={() => open(null)}>{tr('返回列表', 'Back to list')}</button>
        </header>
        <div className="cms-info">
          {!editing._id && <>
            <label className="cfg-input"><span>{tr('类型', 'Type')}</span>
              <select value={prefix} onChange={(e) => {
                setPrefix(e.target.value);
                change({ slug: e.target.value + values.slug.slice(prefix.length) });
              }}>
                <option value="">{help}</option><option value="fandom-">{article}</option>
              </select>
            </label>
            <label className="cfg-input"><span>{tr('地址，保存后固定', 'Permanent address')}</span>
              <input name="slug" dir="ltr" required pattern="[a-z0-9]+(-[a-z0-9]+)*" maxLength={80 - prefix.length}
                placeholder="spring-guide" value={values.slug.slice(prefix.length)}
                onChange={(e) => change({ slug: prefix + e.target.value.toLowerCase().trim() })} />
              <small>{pathFor(values.slug)}</small>
            </label>
          </>}
          <label className="cfg-input"><span>{tr('排序', 'Order')}</span>
            <input type="number" required min={-9999} max={9999} value={values.sortOrder}
              onChange={(e) => change({ sortOrder: e.target.value === '' ? '' : e.target.valueAsNumber })} />
          </label>
          <label className="cfg-input"><span>{tr('保存后的状态', 'Status after save')}</span>
            <select name="status" value={values.isActive ? 'on' : 'off'} onChange={(e) => change({ isActive: e.target.value === 'on' })}>
              <option value="off">{hidden}</option><option value="on">{published}</option>
            </select>
          </label>
        </div>
      </section>
      <div className="cms-columns">
        <section className="cfg-group">
          <label className="cfg-input"><span>{tr('内容语言', 'Language')}</span>
            <select name="locale" value={locale} onChange={(e) => { setLocale(e.target.value); setPreview(null); setMessage(null); }}>
              {LOCALE_TAGS.map((tag) => <option value={tag} key={tag}>
                {LOCALE_LABELS[tag]}{tag === primary ? tr(' (默认)', ' (default)') : ''}{values.titleLocalized[tag] ? ' ✓' : ''}
              </option>)}
            </select>
          </label>
          <label className="cfg-input"><span>{tr('标题', 'Title')}</span>
            <input name="title" dir="auto" maxLength={160} value={values.titleLocalized[locale] || ''}
              onChange={(e) => updateText('titleLocalized', e.target.value)} />
          </label>
          <label className="cfg-input"><span>{tr('正文', 'Body')}</span>
            <textarea dir="auto" rows={9} maxLength={50000} value={values.descriptionLocalized[locale] || ''}
              onChange={(e) => updateText('descriptionLocalized', e.target.value)} />
          </label>
          <p>{tr('支持纯文本、基础 HTML 和 {{contactEmail}}。请先核对预览。', 'Plain text, basic HTML and {{contactEmail}} supported. Check the preview before publishing.')}</p>
        </section>
        <section className="cfg-group cms-preview">
          <header><h2>{previewTitle}</h2>
            <button type="button" onClick={() => submit(true)}>{tr('生成预览', 'Preview')}</button>
          </header>
          {preview ? <div className="cms-reader" dir="auto">
            <small>{locale} · {preview.source === 'exact' ? tr('当前语言', 'Current language') : tr('使用回退内容', 'Fallback content')}</small>
            <h3>{preview.title}</h3>
            <iframe title={previewTitle} sandbox="" srcDoc={'<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;"><style>body{margin:0;color:#e1dde6;font:16px/1.8 system-ui;overflow-wrap:anywhere;white-space:pre-line}a{color:#ff829a;pointer-events:none}img{max-width:100%}</style><body dir="auto">' + preview.html} />
          </div> : <p>{tr('预览会使用实际的语言回退和客服邮箱。外部图片与链接仅在前台生效。', 'Preview checks language fallback and contact details. External images and links are disabled here.')}</p>}
        </section>
      </div>
    </fieldset>
    <div className="cfg-actions" data-active={dirty || busy}>
      <span role={message?.error ? 'alert' : 'status'}>{message?.text || (dirty ? tr('有未保存的更改', 'Unsaved changes') : '')}</span>
      <button className="ops-primary" type="submit" disabled={busy || !dirty}>{busy ? tr('处理中…', 'Working…') : action}</button>
    </div>
  </form>;
}
