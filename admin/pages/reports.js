import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import Layout from '../components/Layout';
import Pagination from '../components/Pagination';
import Modal from '../components/Modal';
import { api } from '../lib/api';
import { i18n, uiCopy, operatorLocale } from '../lib/i18n';
import useLang from '../lib/useLang';
import { toast } from '../components/Toast';

const copy = {
  zh: {
    title: '举报处理', all: '全部', open: '待处理', assigned: '已分派', closed: '已结案',
    search: '搜索', placeholder: '理由、处理人或完整 ID', reset: '清空筛选', refresh: '刷新列表',
    video: '单集', series: '剧目', detail: '详情', assign: '分派', close: '结案', submit: '提交举报',
    failed: '暂时无法读取举报，请检查网络和访问权限。', retry: '重试', loading: '正在读取举报…',
    empty: '暂无举报', noMatch: '没有符合条件的举报', history: '处理记录', profile: '查看举报人',
    assignTitle: '分派给当前管理员', closeTitle: '确认结案', note: '处理备注（可选）',
    warning: '本次结案仅结束举报处理，不会自动下架内容。', confirm: '确认', cancel: '取消',
    changed: '未能确认操作结果。请关闭弹窗并刷新列表，核对处理记录。', busy: '提交中…',
    report: '举报编号', subject: '内容编号', owner: '处理人', done: '完成', none: '暂无处理记录',
  },
  en: {
    title: 'Reports', all: 'All', open: 'Open', assigned: 'Assigned', closed: 'Closed',
    search: 'Search', placeholder: 'Reason, assignee or exact ID', reset: 'Clear filters', refresh: 'Refresh reports',
    video: 'Episode', series: 'Series', detail: 'Details', assign: 'Assign', close: 'Close', submit: 'Reported',
    failed: 'Could not load reports. Check your connection and access.', retry: 'Retry', loading: 'Loading reports…',
    empty: 'No reports yet', noMatch: 'No matching reports', history: 'Activity', profile: 'View reporter',
    assignTitle: 'Assign this report to me', closeTitle: 'Close report', note: 'Note (optional)',
    warning: 'Closing this report will leave the content online if published.', confirm: 'Confirm', cancel: 'Cancel',
    changed: 'Unable to confirm. Close this window and refresh the list to check activity.', busy: 'Saving…',
    report: 'Report ID', subject: 'Content ID', owner: 'Assigned to', done: 'Done', none: 'No activity yet',
  },
};
const statuses = ['all', 'open', 'assigned', 'closed'];

export default function Reports() {
  const [lang, setLang] = useLang('zh');
  const c = uiCopy(lang, copy);
  const router = useRouter();
  const status = statuses.includes(router.query.status) ? router.query.status : 'all';
  const q = typeof router.query.q === 'string' ? router.query.q.slice(0, 80) : '';
  const page = Math.max(1, parseInt(router.query.page, 10) || 1);
  const size = [5, 10, 15, 20].includes(Number(router.query.size)) ? Number(router.query.size) : 20;
  const [term, setTerm] = useState(q);
  const [result, setResult] = useState(null);
  const [revision, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [action, setAction] = useState(null);
  const [note, setNote] = useState('');
  const [failedAction, setFailedAction] = useState(false);
  const [detail, setDetail] = useState(null);
  const params = new URLSearchParams({ start: page, limit: size, status: status === 'all' ? '' : status, q });
  const url = '/api/admin/admin/reports?' + params;
  const key = url + '#' + revision;
  const loaded = result?.key === key;
  const data = loaded ? result : null;
  const filtered = !!q || status !== 'all';
  const reload = () => refresh((n) => n + 1);
  const date = (value) => value ? new Date(value).toLocaleString(operatorLocale(lang)) : '—';
  const navigate = (changes) => {
    const query = { status, q, size, page: 1, ...changes };
    if (query.status === 'all') delete query.status;
    if (!query.q) delete query.q;
    router.push({ pathname: '/reports', query }, undefined, { shallow: true });
  };

  useEffect(() => { setTerm(q); }, [q]);
  useEffect(() => {
    if (!router.isReady) return;
    let active = true;
    api.get(url).then((res) => {
      if (!active) return;
      if (!res?.status || !Array.isArray(res.data) || !res.counts) throw new Error();
      const last = Math.max(1, Math.ceil(res.total / size));
      if (last < page) {
        router.replace({ pathname: '/reports', query: { ...router.query, page: last } }, undefined, { shallow: true });
        return;
      }
      const { open, assigned, closed } = res.counts;
      setResult({ key, rows: res.data, total: res.total, counts: { ...res.counts, all: open + assigned + closed } });
    }).catch(() => { if (active) setResult({ key, failed: true }); });
    return () => { active = false; };
  }, [router.isReady, url, key, page, size]);

  const begin = (report, mode) => {
    setNote('');
    setFailedAction(false);
    setAction({ report, mode });
  };
  const cancel = () => {
    if (busy) return;
    setAction(null);
    if (failedAction) reload();
  };
  const submit = async () => {
    if (!action || busy || failedAction) return;
    setBusy(true);
    try {
      const res = await api.post('/api/admin/admin/reports/' + action.report._id + '/' + action.mode,
        { note: note.trim(), expectedStatus: action.report.status });
      if (!res?.status) throw new Error();
      toast.success(c[res.data.status]);
      setAction(null);
      reload();
    } catch {
      setFailedAction(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Layout t={i18n[lang]} lang={lang} setLang={setLang}>
      <header className="ops-heading">
        <h1>{c.title}</h1>
        <button className="ops-period" type="button" onClick={reload} disabled={!loaded} aria-label={c.refresh}>
          <i className="bi bi-arrow-clockwise" />
        </button>
      </header>
      <section className="report-queue">
        <div className="report-tools">
          <div className="report-filters">
            {statuses.map((id) => <button type="button" key={id} aria-pressed={status === id}
              onClick={() => navigate({ status: id })}>
              {c[id]} <span>{data?.counts?.[id] ?? '–'}</span>
            </button>)}
          </div>
          <form role="search" onSubmit={(e) => { e.preventDefault(); navigate({ q: term.trim() }); }}>
            <input type="search" value={term} maxLength={80} aria-label={c.placeholder} placeholder={c.placeholder}
              onChange={(e) => setTerm(e.target.value)} />
            <button type="submit" className="report-primary">{c.search}</button>
          </form>
        </div>
        {filtered && <button className="report-reset" type="button" onClick={() => navigate({ status: 'all', q: '' })}>{c.reset}</button>}
        {!loaded ? <div role="status" className="ops-feedback">{c.loading}</div>
          : data.failed ? <div role="alert" className="ops-feedback">{c.failed}<button onClick={reload}>{c.retry}</button></div>
          : !data.rows.length ? <div role="status" className="ops-feedback">{filtered ? c.noMatch : c.empty}</div>
          : <>
            {data.rows.map((row) => <article key={row._id}>
              <div className="report-info">
                <header>
                  <strong className={'report-state ' + row.status}>{c[row.status]}</strong>
                  <span>{c[row.type]}</span><time>{date(row.createdAt)}</time>
                  {row.assignee && <span>{c.owner} · {row.assignee}</span>}
                </header>
                <p>{row.reason}</p>
                <small>{c.subject} · {row.videoId || '—'}</small>
              </div>
              <div className="report-actions">
                <button onClick={() => setDetail(row)}>{c.detail}</button>
                {row.status === 'open' && <button className="report-primary" onClick={() => begin(row, 'assign')}>{c.assign}</button>}
                {row.status !== 'closed' && <button className={row.status === 'assigned' ? 'report-primary' : ''}
                  onClick={() => begin(row, 'close')}>{c.close}</button>}
              </div>
            </article>)}
            <Pagination total={data.total} rowsPerPage={size} activePage={page} lang={lang}
              onPageChange={(n) => navigate({ page: n })} onRowsPerPageChange={(n) => navigate({ size: n })} />
          </>}
      </section>
      <Modal open={!!action} onClose={cancel} title={action?.mode === 'assign' ? c.assignTitle : c.closeTitle}
        footer={<div className="report-actions">
          <button onClick={cancel} disabled={busy}>{c.cancel}</button>
          <button className="report-primary" onClick={submit} disabled={busy || failedAction}>{busy ? c.busy : c.confirm}</button>
        </div>}>
        <div className="report-detail">
          <small>{c.report} · {action?.report._id}</small>
          <p>{action?.report.reason}</p>
          {action?.mode === 'close' && <p className="report-warning">{c.warning}</p>}
          <label>{c.note}
            <textarea rows={4} maxLength={500} value={note} disabled={busy} onChange={(e) => setNote(e.target.value)} />
          </label>
          <small>{note.length} / 500</small>
          {failedAction && <p role="alert">{c.changed}</p>}
        </div>
      </Modal>
      <Modal open={!!detail} onClose={() => setDetail(null)} title={c.detail}
        footer={<div className="report-actions"><button onClick={() => setDetail(null)}>{c.done}</button></div>}>
        {detail && <div className="report-detail">
          <small>{c.report} · {detail._id}</small>
          <p>{detail.reason}</p>
          <p>{c[detail.type]} · {detail.videoId || '—'}</p>
          <p>{c[detail.status]} {detail.assignee}</p>
          {detail.userId && <Link href={{ pathname: '/viewProfile', query: { userId: detail.userId } }}>
            {c.profile} <i className="bi bi-arrow-right" /></Link>}
          <h3>{c.history}</h3>
          {!detail.timeline?.length && <small>{c.none}</small>}
          {detail.timeline?.map((entry) => <section key={entry._id || entry.at}>
            <strong>{c[entry.action]}</strong> · {date(entry.at)}
            {entry.by && <small>{entry.by}</small>}
            {entry.note && <p>{entry.note}</p>}
          </section>)}
        </div>}
      </Modal>
    </Layout>
  );
}
