import { useCallback, useEffect, useRef, useState } from 'react';
import { Modal } from 'react-bootstrap';
import Layout from '../components/Layout';
import { api } from '../lib/api';
import { i18n, uiCopy, operatorLocale } from '../lib/i18n';
import useLang from '../lib/useLang';

const BASE = '/api/admin/credentials';
const FILTERS = ['all', 'active', 'review', 'failed', 'missing'];
const ICONS = ['grid', 'check-circle', 'hourglass-split', 'exclamation-triangle', 'dash-circle'];
const copy = {
  zh: {
    all: '全部配置', active: '已启用', review: '待处理', failed: '测试异常', missing: '未填写',
    draft: '草稿', disabled: '已停用', ok: '测试通过', skipped: '已跳过', untested: '未测试',
    format: '校验格式', test: '测试连接', enable: '启用', disable: '停用', rotate: '轮换', save: '保存草稿',
    rollback: '回滚', history: '变更历史', close: '关闭', edit: '管理', add: '填写', audit: '操作审计',
    loading: '处理中…', error: '操作未完成，请检查网络或管理员权限后重试。', retry: '重试',
    newValue: '新值', search: '搜索配置名称或字段', provider: '全部分组', empty: '没有符合条件的配置', reset: '清除筛选',
    export: '导出脱敏配置', import: '导入配置', noHistory: '暂无记录', view: '查看',
    noTest: '此项没有自动测试，不能直接启用。', testFirst: '请先测试当前版本，通过后才能启用。',
    change: '将停用当前值并生成新草稿，需要重新测试和启用。确认继续？',
    apply: '将更改当前服务的配置状态，确认继续？', done: '操作完成', saved: '已保存为草稿',
    note: '仅显示掩码。站点域名、前端 API 地址和支付公钥变更后，还需核对构建配置并重新发布对应前端。',
    invalid: '导入失败，请检查 JSON 格式、字段名和非空值。', entries: '将写入草稿，覆盖后原配置立即停用。确认导入？',
    noMatch: '未读取到最新状态，请重新加载。', latest: '最近测试', sensitive: '敏感', rejected: '失败',
  },
  en: {
    all: 'All fields', active: 'Active', review: 'Needs review', failed: 'Test issues', missing: 'Not set',
    draft: 'Draft', disabled: 'Disabled', ok: 'Test passed', skipped: 'Skipped', untested: 'Not tested',
    format: 'Check format', test: 'Test', enable: 'Enable', disable: 'Disable', rotate: 'Rotate', save: 'Save draft',
    rollback: 'Roll back', history: 'History', close: 'Close', edit: 'Manage', add: 'Set up', audit: 'Audit log',
    loading: 'Working…', error: 'Action failed. Check your connection and admin permissions.', retry: 'Retry',
    newValue: 'New value', search: 'Search name or field key', provider: 'All groups', empty: 'No matching fields', reset: 'Clear filters',
    export: 'Export masked data', import: 'Import settings', noHistory: 'No entries', view: 'View',
    noTest: 'No automated test available. This field cannot be enabled directly.', testFirst: 'Test this version before enabling it.',
    change: 'This replaces the current value with a draft. You must test and enable it again. Continue?',
    apply: 'This changes the service configuration. Continue?', done: 'Done', saved: 'Draft saved',
    note: 'Only masked values are shown. Check build configuration and redeploy affected clients after changing domains, public API addresses or public payment keys.',
    invalid: 'Import failed. Check the JSON format, field names and non-empty values.', entries: 'Import as drafts and deactivate existing values?',
    noMatch: 'Reload to check the latest status.', latest: 'Last test', sensitive: 'Secret', rejected: 'Failed',
  },
};

function matches(field, filter) {
  const issue = !!field.lastTestResult && !['ok', 'skipped'].includes(field.lastTestResult);
  switch (filter) {
    case 'missing': return !field.present;
    case 'failed': return issue;
    case 'review': return field.present && field.status !== 'active' && !issue;
    case 'active': return field.present && field.status === 'active';
    default: return true;
  }
}

function Status({ field, c }) {
  const status = field.present ? field.status : 'missing';
  return <span className={'vault-state is-' + status}>{c[status]}</span>;
}

function TestResult({ field, c }) {
  const [lang] = useLang();
  if (!field.present) return null;
  const result = field.lastTestResult;
  return <div className="vault-test">
    <span className={matches(field, 'failed') ? 'vault-warn' : result === 'ok' ? 'vault-ok' : ''}>
      {result ? c[result] || c.failed : c.untested}
    </span>
    {field.lastTestAt && <time dateTime={field.lastTestAt}>{new Date(field.lastTestAt).toLocaleString(operatorLocale(lang))}</time>}
    {field.lastTestMessage && <small>{field.lastTestMessage}</small>}
  </div>;
}

function History({ target, c, rollback, busy, revision }) {
  const [lang] = useLang();
  const [rows, setRows] = useState(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const { provider, key } = target || {};
  useEffect(() => {
    let active = true;
    setFailed(false);
    setRows(null);
    const path = key ? '/history?' + new URLSearchParams({ provider, key }) : '/audit';
    api.get(BASE + path).then((res) => {
      if (!res.status) throw new Error();
      if (active) setRows(res.data);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [provider, key, retry, revision]);
  if (failed) return <div role="alert">{c.error} <button onClick={() => setRetry(retry + 1)}>{c.retry}</button></div>;
  if (rows === null) return <div role="status">{c.loading}</div>;
  if (!rows.length) return <p>{c.noHistory}</p>;
  return <ol className="vault-history">
    {rows.map((row, index) => <li key={row._id || index}>
      <div>
        <strong>{row.version && 'v' + row.version + ' · '}{c[row.action] || row.action}</strong>
        {row.key && !key && <span> · {row.provider}.{row.key}</span>}
        <small>{row.actorName} · {new Date(row.createdAt).toLocaleString(operatorLocale(lang))}</small>
        {row.message && <small>{row.message}</small>}
      </div>
      {key && row.version < target.version && rows[index - 1]?.version !== row.version &&
        <button disabled={busy} onClick={() => rollback(row.version)}>{c.rollback} v{row.version}</button>}
    </li>)}
  </ol>;
}

function CredentialEditor({ field, close, c, refresh, zh }) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const [history, setHistory] = useState(false);
  const [revision, setRevision] = useState(0);
  const { provider, key, present, status, tester } = field;
  const active = status === 'active';
  const tested = field.lastTestResult === 'ok';
  const testable = tester !== 'none';
  const act = async (action, params = {}) => {
    if (busy) return;
    if (['rotate', 'rollback'].includes(action) || (action === 'save' && present)) {
      if (!window.confirm(c.change)) return;
    } else if (['enable', 'disable'].includes(action) && !window.confirm(c.apply)) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api[action === 'save' ? 'put' : 'post'](BASE + '/' + action, { provider, key, ...params });
      if (!res?.status) {
        setFeedback({ error: true, text: res?.message || c.error });
        return;
      }
      setValue('');
      if (!(await refresh())) {
        setFeedback({ error: true, text: c.noMatch });
        return;
      }
      setRevision((n) => n + 1);
      const result = res.data?.result;
      setFeedback({ error: !!result && result !== 'ok', text: result ? c[result] || c.failed :
        ['save', 'rotate', 'rollback'].includes(action) ? c.saved : c.done });
    } catch {
      setFeedback({ error: true, text: c.error });
    } finally {
      setBusy(false);
    }
  };

  return <Modal show centered scrollable onHide={() => { if (!busy) close(); }} className="vault-modal">
    <Modal.Header closeButton={!busy} closeLabel={c.close}>
      <Modal.Title>{zh ? field.label : key}</Modal.Title>
    </Modal.Header>
    <Modal.Body>
      <div className="vault-meta"><Status field={field} c={c} /> {provider}.{key} {present && '· v' + field.version}</div>
      <label className="cfg-input">
        <span>{c.newValue} {field.secret && <small>{c.sensitive}</small>}</span>
        <input type={field.secret ? 'password' : 'text'} value={value} autoComplete="new-password"
          onChange={(e) => { setValue(e.target.value); setFeedback(null); }} disabled={busy} />
      </label>
      <div className="vault-tools">
        <button className="ops-primary" disabled={busy || !value.trim()} onClick={() => act('save', { value })}>{c.save}</button>
        {present && <button disabled={busy || !value.trim()} onClick={() => act('rotate', { value })}>{c.rotate}</button>}
      </div>
      {present && <>
        <h3>{c.latest}</h3>
        <TestResult field={field} c={c} />
        {!active && !tested && <p>{testable ? c.testFirst : c.noTest}</p>}
        <div className="vault-tools">
          <button disabled={busy || !!value || !testable} onClick={() => act('test')}>{tester === 'format' ? c.format : c.test}</button>
          {active ? <button disabled={busy || !!value} onClick={() => act('disable')}>{c.disable}</button>
            : <button disabled={busy || !!value || !tested} onClick={() => act('enable')}>{c.enable}</button>}
          <button aria-expanded={history} onClick={() => setHistory(!history)}>{c.history}</button>
        </div>
      </>}
      {busy ? <p role="status">{c.loading}</p> : feedback && <p role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
      {history && <History target={field} c={c} busy={busy || !!value} revision={revision} rollback={(version) => act('rollback', { version })} />}
    </Modal.Body>
  </Modal>;
}

export default function CredentialsPage() {
  const [lang, setLang] = useLang('zh');
  const zh = lang === 'zh';
  const c = uiCopy(lang, copy);
  const [groups, setGroups] = useState([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [groupId, setGroupId] = useState('');
  const [selected, setSelected] = useState('');
  const [audit, setAudit] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importReport, setImportReport] = useState('');
  const fileRef = useRef(null);

  const refresh = useCallback(async () => {
    try {
      const [meta, state] = await Promise.all([api.get(BASE + '/meta'), api.get(BASE)]);
      if (!meta?.status || !state?.status) throw new Error();
      setGroups(meta.data.groups.map((group) => {
        const fields = state.data.find((item) => item.group === group.id).fields;
        return {
          ...group,
          fields: fields.map((field) => ({
            ...field, provider: group.id,
            tester: group.fields.find((item) => item.key === field.key)?.tester,
          })),
        };
      }));
      setFailed(false);
      return true;
    } catch {
      setFailed(true);
      setSelected('');
      return false;
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    const group = new URLSearchParams(window.location.search).get('group');
    if (group) setGroupId(group);
    refresh();
  }, [refresh]);

  // 导出：只包含目录、状态、版本与尾部掩码，永不包含明文或密文包。
  const exportSanitized = () => {
    const payload = {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      note: '脱敏部署配置：仅含元数据与尾部掩码；请通过后台表单填写真实值并逐项测试后再启用。',
      groups: groups.map((group) => ({
        group: group.id,
        label: group.label,
        fields: group.fields.map((field) => ({
          key: field.key,
          label: field.label,
          secret: field.secret,
          present: field.present,
          status: field.status,
          version: field.version,
          tailMask: field.tailMask,
          lastTestResult: field.lastTestResult,
          lastTestAt: field.lastTestAt,
        })),
      })),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'lumedrama-credentials.sanitized.json';
    link.click();
    URL.revokeObjectURL(url);
  };


  async function importConfig(file) {
    if (!file) return;
    setImportReport('');
    setImporting(true);
    try {
      const parsed = JSON.parse(await file.text());
      const entries = Array.isArray(parsed?.credentials) ? parsed.credentials :
        Object.entries(parsed).map(([identity, value]) => {
          const [provider, key] = identity.split('.');
          return { provider, key, value };
        });
      const allowed = new Set(fields.map((item) => item.provider + '.' + item.key));
      const accepted = entries.filter((entry) => entry && ['string', 'number', 'boolean'].includes(typeof entry.value)
        && String(entry.value).trim() && allowed.has(entry.provider + '.' + entry.key));
      if (!accepted.length) throw new Error();
      if (!window.confirm(accepted.length + ' · ' + c.entries)) return;
      let saved = 0;
      for (const { provider, key, value } of accepted) {
        try {
          const res = await api.put(BASE + '/save', { provider, key, value: String(value) });
          if (res?.status) saved++;
        } catch { /* Include this entry in the failed count. */ }
      }
      setImportReport(c.saved + ' ' + saved + ' · ' + c.rejected + ' ' + (entries.length - saved));
      await refresh();
    } catch {
      setImportReport(c.invalid);
    } finally {
      setImporting(false);
      fileRef.current.value = '';
    }
  }

  const fields = groups.flatMap((group) => group.fields);
  const current = fields.find((item) => item.provider + '.' + item.key === selected);
  const scoped = groups.some((group) => group.id === groupId) ? groups.filter((group) => group.id === groupId) : groups;
  const scopedFields = scoped.flatMap((group) => group.fields);
  const visible = scoped.map((group) => ({
    ...group,
    fields: group.fields.filter((item) => matches(item, filter) &&
      [item.key, item.label, group.label, group.id].join(' ').toLowerCase().includes(query.trim().toLowerCase())),
  })).filter((group) => group.fields.length);
  const reset = () => { setQuery(''); setGroupId(''); setFilter('all'); };

  return (
    <Layout t={i18n[lang]} lang={lang} setLang={setLang}>
      <div className="vault">
        <header className="ops-heading">
          <h1>{i18n[lang].sidebar.credentials}</h1>
          <div className="vault-tools">
            <button disabled={importing} onClick={() => setAudit(true)}><i className="bi bi-clock-history" /> {c.audit}</button>
            <button disabled={loading || failed || importing} onClick={exportSanitized}><i className="bi bi-download" /> {c.export}</button>
            <button disabled={loading || failed || importing} onClick={() => fileRef.current.click()} className="ops-primary">
              <i className="bi bi-upload" /> {importing ? c.loading : c.import}
            </button>
            <input ref={fileRef} type="file" hidden accept=".json,application/json" aria-label={c.import}
              onChange={(e) => importConfig(e.target.files?.[0])} />
          </div>
        </header>
        {importReport && <p role="status">{importReport}</p>}
        {loading ? <div className="ops-feedback" role="status">{c.loading}</div>
          : failed ? <div className="ops-feedback" role="alert">{c.error}<button onClick={refresh}>{c.retry}</button></div>
          : <>
            <div className="vault-summary">
              {FILTERS.map((id, i) => <button key={id} aria-pressed={id === filter} onClick={() => setFilter(id)}>
                <i className={'bi bi-' + ICONS[i]} aria-hidden="true" />
                <span>{c[id]}</span><strong>{scopedFields.filter((item) => matches(item, id)).length}</strong>
              </button>)}
            </div>
            <div className="vault-filter">
              <label><i className="bi bi-search" /><input type="search" aria-label={c.search} placeholder={c.search}
                value={query} onChange={(e) => setQuery(e.target.value)} /></label>
              <select aria-label={c.provider} value={groupId} onChange={(e) => setGroupId(e.target.value)}>
                <option value="">{c.provider}</option>
                {groups.map((group) => <option value={group.id} key={group.id}>{zh ? group.label : group.id}</option>)}
              </select>
            </div>
            <p className="vault-note"><i className="bi bi-shield-check" /> {c.note}</p>
            {!visible.length && <div className="ops-feedback" role="status">{c.empty}<button onClick={reset}>{c.reset}</button></div>}
            {visible.map((group) => <section key={group.id} className="vault-group">
              <h2>{zh ? group.label : group.id} <span>{group.fields.length}</span></h2>
              {group.fields.map((field) => <article className="vault-row" key={field.key}>
                <div><strong>{zh ? field.label : field.key}</strong>
                  <small>{field.secret && <i className="bi bi-lock" title={c.sensitive} />} {zh ? field.key : group.id}</small>
                </div>
                <div><Status field={field} c={c} />
                  {field.present && <small>v{field.version} · {field.tailMask}</small>}
                </div>
                <div><TestResult field={field} c={c} /></div>
                <button disabled={importing} onClick={() => setSelected(group.id + '.' + field.key)}>
                  {field.present ? c.edit : c.add} <i className="bi bi-chevron-right" />
                </button>
              </article>)}
            </section>)}
          </>}
      </div>
      {current && <CredentialEditor field={current} refresh={refresh} c={c} zh={zh} close={() => setSelected('')} />}
      <Modal show={audit} centered scrollable onHide={() => setAudit(false)} className="vault-modal">
        <Modal.Header closeButton closeLabel={c.close}><Modal.Title>{c.audit}</Modal.Title></Modal.Header>
        <Modal.Body>{audit && <History c={c} />}</Modal.Body>
      </Modal>
    </Layout>
  );
}
