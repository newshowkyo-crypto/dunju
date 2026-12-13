import { useEffect, useState } from 'react';
import Layout from '../components/Layout';
import Table from '../components/Table';
import Modal from '../components/Modal';
import { api } from '../lib/api';
import { i18n } from '../lib/i18n';
import useLang from '../lib/useLang';
import { toast } from '../components/Toast';

// L42 举报处理：列表 → 分派 → 结案，timeline 可审计。
const STATUS_LABEL = { open: '待处理', assigned: '已分派', closed: '已结案' };
const FILTERS = [
  { key: '', label: '全部' },
  { key: 'open', label: '待处理' },
  { key: 'assigned', label: '已分派' },
  { key: 'closed', label: '已结案' },
];

function fmtDate(d) {
  if (!d) return '-';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return '-';
  return dt.toLocaleString();
}

export default function Reports() {
  const [lang, setLang] = useLang('zh');
  const t = i18n[lang];
  const [rows, setRows] = useState([]);
  const [filter, setFilter] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  const [action, setAction] = useState(null); // { report, mode: 'assign'|'close' }
  const [note, setNote] = useState('');
  const [detail, setDetail] = useState(null);

  const load = () => {
    setLoading(true);
    const qs = filter ? `?status=${encodeURIComponent(filter)}` : '';
    api
      .get(`/api/admin/admin/reports${qs}`)
      .then((res) => {
        if (res && res.status) setRows(res.data || []);
        else toast.error(res?.message || '加载失败');
      })
      .catch(() => toast.error('网络错误'))
      .finally(() => setLoading(false));
  };

  useEffect(load, [filter]);

  const submitAction = async () => {
    if (!action) return;
    setBusy(true);
    try {
      const res = await api.post(
        `/api/admin/admin/reports/${action.report._id}/${action.mode}`,
        { note }
      );
      if (res && res.status) {
        toast.success(action.mode === 'assign' ? '已分派' : '已结案');
        setAction(null);
        setNote('');
        load();
      } else {
        toast.error(res?.message || '操作失败');
      }
    } catch (err) {
      toast.error(err?.message || '网络错误');
    } finally {
      setBusy(false);
    }
  };

  const columns = [
    { Header: '提交时间', body: 'createdAt', Cell: ({ row }) => fmtDate(row.createdAt) },
    { Header: '类型', body: 'type' },
    { Header: '理由', body: 'reason' },
    { Header: '视频', body: 'videoId' },
    {
      Header: '状态',
      body: 'status',
      Cell: ({ row }) => (
        <span className={`badge bg-${row.status === 'closed' ? 'secondary' : row.status === 'assigned' ? 'info' : 'warning'}`}>
          {STATUS_LABEL[row.status] || row.status}
        </span>
      ),
    },
    { Header: '分派给', body: 'assignee' },
    {
      Header: '操作',
      Cell: ({ row }) => (
        <div className="d-flex gap-2 justify-content-center">
          <button type="button" className="btn btn-sm btn-outline-light" onClick={() => setDetail(row)}>
            详情
          </button>
          {row.status !== 'closed' && (
            <>
              {row.status !== 'assigned' && (
                <button
                  type="button"
                  className="btn btn-sm btn-outline-info"
                  onClick={() => {
                    setAction({ report: row, mode: 'assign' });
                    setNote('');
                  }}
                >
                  分派
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm btn-outline-success"
                onClick={() => {
                  setAction({ report: row, mode: 'close' });
                  setNote('');
                }}
              >
                结案
              </button>
            </>
          )}
        </div>
      ),
    },
  ];

  return (
    <Layout t={t} lang={lang} setLang={setLang}>
      <div className="main ml-4">
        <div className="mainAdmin ml-4">
          <div className="d-flex align-items-center justify-content-between mb-3">
            <h5 className="m-0 text-white">{t.sidebar?.reports || '举报处理'}</h5>
            <div className="d-flex gap-2">
              {FILTERS.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  className={`btn btn-sm ${filter === f.key ? 'btn-light' : 'btn-outline-light'}`}
                  onClick={() => setFilter(f.key)}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {loading ? (
            <p className="text-white p-3">加载中…</p>
          ) : (
            <Table columns={columns} rows={rows} rowKey="_id" emptyText="暂无举报" />
          )}
        </div>
      </div>

      <Modal
        open={!!action}
        onClose={() => setAction(null)}
        title={action?.mode === 'assign' ? '分派举报' : '结案'}
        footer={
          <div className="d-flex justify-content-end gap-2">
            <button type="button" className="btn btn-outline-light" onClick={() => setAction(null)}>
              取消
            </button>
            <button type="button" className="btn btn-light" onClick={submitAction} disabled={busy}>
              {busy ? '提交中…' : '确认'}
            </button>
          </div>
        }
      >
        <p className="text-muted">
          举报 #{action?.report?._id}（{STATUS_LABEL[action?.report?.status] || action?.report?.status}）
        </p>
        <textarea
          className="form-control"
          rows={3}
          placeholder="处理备注（可选，最长 500 字符）"
          value={note}
          maxLength={500}
          onChange={(e) => setNote(e.target.value)}
        />
      </Modal>

      <Modal open={!!detail} onClose={() => setDetail(null)} title="举报详情">
        {detail && (
          <div>
            <p className="mb-1"><strong>理由：</strong>{detail.reason}</p>
            <p className="mb-1"><strong>类型：</strong>{detail.type}</p>
            <p className="mb-1"><strong>视频 ID：</strong>{detail.videoId || '-'}</p>
            <p className="mb-3"><strong>状态：</strong>{STATUS_LABEL[detail.status] || detail.status}</p>
            <h6>审计时间线</h6>
            <ul className="list-unstyled small text-muted">
              {(detail.timeline || []).map((e, i) => (
                <li key={i}>
                  [{fmtDate(e.at)}] {e.action}
                  {e.note ? ` — ${e.note}` : ''}
                  {e.by ? `（${e.by}）` : ''}
                </li>
              ))}
            </ul>
          </div>
        )}
      </Modal>
    </Layout>
  );
}
