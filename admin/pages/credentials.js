import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Card, Badge, Button, Form, Modal, Table, Alert, Spinner } from 'react-bootstrap';
import Layout from '../components/Layout';
import PageHeader from '../components/PageHeader';
import { api } from '../lib/api';

// P1 后台凭证中心：分组表单 + 草稿保存 + 连接测试 + 启停 + 轮换 + 回滚 + 审计。
// 接口只返回掩码与元数据；本页面不接收、不存储、不上传任何明文之外的值。

const STATUS_STYLE = {
  active: { variant: 'success', text: '已启用' },
  draft: { variant: 'secondary', text: '草稿' },
  disabled: { variant: 'warning', text: '已停用' },
};

const TEST_STYLE = {
  ok: { variant: 'success', text: '通过' },
  fail: { variant: 'danger', text: '失败' },
  skipped: { variant: 'secondary', text: '跳过' },
};

function FieldRow({ group, field, onChanged, onHistory }) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const call = async (action, payload, emptyValueOk = false) => {
    setBusy(action);
    setError('');
    try {
      let res;
      if (action === 'save') {
        res = await api.put('/api/admin/credentials/save', payload);
      } else {
        res = await api.post(`/api/admin/credentials/${action}`, payload);
      }
      if (!res?.status) {
        setError(res?.message || '操作失败');
      }
      setValue('');
      onChanged();
      return res;
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setBusy('');
    }
  };

  const base = { provider: group.id, key: field.key };

  return (
    <tr>
      <td>
        <div className="fw-semibold">{field.label}</div>
        <div className="text-muted small">{field.key}{field.secret ? ' · 敏感' : ''}</div>
      </td>
      <td>
        {field.present ? (
          <>
            <Badge bg={STATUS_STYLE[field.status]?.variant || 'secondary'}>{STATUS_STYLE[field.status]?.text || field.status}</Badge>{' '}
            <span className="font-monospace">{field.tailMask}</span>
            <div className="text-muted small">v{field.version}</div>
          </>
        ) : (
          <Badge bg="light" text="dark">未填写</Badge>
        )}
        {field.lastTestResult ? (
          <div className="small">
            测试：<Badge bg={TEST_STYLE[field.lastTestResult]?.variant || 'secondary'}>{TEST_STYLE[field.lastTestResult]?.text || field.lastTestResult}</Badge>{' '}
            <span className="text-muted">{field.lastTestMessage}</span>
          </div>
        ) : null}
        {error ? <div className="text-danger small mt-1">{error}</div> : null}
      </td>
      <td style={{ minWidth: 260 }}>
        <Form.Control
          type={field.secret ? 'password' : 'text'}
          size="sm"
          placeholder={field.secret ? '输入新值（不会回显）' : '输入值'}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          autoComplete="off"
        />
        <div className="d-flex flex-wrap gap-1 mt-1">
          <Button size="sm" variant="primary" disabled={!value || !!busy} onClick={() => call('save', { ...base, value })}>
            {busy === 'save' ? '保存中…' : '保存草稿'}
          </Button>
          <Button size="sm" variant="outline-secondary" disabled={!field.present || !!busy} onClick={() => call('test', base)}>
            测试连接
          </Button>
          {field.present && field.status !== 'active' ? (
            <Button size="sm" variant="success" disabled={!!busy} onClick={() => call('enable', base)}>启用</Button>
          ) : null}
          {field.present && field.status === 'active' ? (
            <Button size="sm" variant="warning" disabled={!!busy} onClick={() => call('disable', base)}>停用</Button>
          ) : null}
          <Button size="sm" variant="info" disabled={!field.present || !value || !!busy} onClick={() => call('rotate', { ...base, value })}>轮换</Button>
          <Button size="sm" variant="outline-dark" disabled={!field.present || !!busy} onClick={() => onHistory(group.id, field.key)}>历史</Button>
        </div>
      </td>
    </tr>
  );
}

export default function CredentialsPage() {
  const [groups, setGroups] = useState([]);
  const [loading, setLoading] = useState(true);
  const [globalError, setGlobalError] = useState('');
  const [historyFor, setHistoryFor] = useState(null);
  const [history, setHistory] = useState([]);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importReport, setImportReport] = useState('');
  const fileRef = useRef(null);

  const refresh = useCallback(async () => {
    try {
      const meta = await api.get('/api/admin/credentials/meta');
      const state = await api.get('/api/admin/credentials');
      if (!meta?.status || !state?.status) throw new Error(meta?.message || state?.message || '加载失败');
      setGroups(meta.data.groups.map((group) => ({
        ...group,
        fields: state.data.find((item) => item.group === group.id)?.fields || group.fields,
      })));
    } catch (err) {
      setGlobalError(String(err?.message || err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  const openHistory = async (provider, key) => {
    setHistoryFor({ provider, key });
    setHistoryBusy(true);
    try {
      const res = await api.get(`/api/admin/credentials/history?provider=${encodeURIComponent(provider)}&key=${encodeURIComponent(key)}`);
      setHistory(res?.data || []);
    } catch (err) {
      setHistory([]);
      setGlobalError(String(err?.message || err));
    } finally {
      setHistoryBusy(false);
    }
  };

  const rollback = async (version) => {
    if (!historyFor || !Number.isInteger(version)) return;
    setHistoryBusy(true);
    try {
      const res = await api.post('/api/admin/credentials/rollback', { ...historyFor, version });
      if (!res?.status) setGlobalError(res?.message || '回滚失败');
      await Promise.all([openHistory(historyFor.provider, historyFor.key), refresh()]);
    } finally {
      setHistoryBusy(false);
    }
  };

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
          lastTestMessage: field.lastTestMessage,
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

  // 导入：接受 {"credentials":[{provider,key,value}]} 或 flat {"provider.key":"value"}；
  // 空值不会被发送（后端同样拒绝空值覆盖）；导入后统一复测，失败项保持草稿。
  const importConfig = async (file) => {
    if (!file) return;
    setImporting(true);
    setImportReport('');
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      let entries = [];
      if (Array.isArray(parsed?.credentials)) {
        entries = parsed.credentials;
      } else if (parsed && typeof parsed === 'object') {
        entries = Object.entries(parsed).map(([identity, value]) => {
          const dot = identity.indexOf('.');
          return { provider: identity.slice(0, dot), key: identity.slice(dot + 1), value };
        });
      } else {
        throw new Error('无法识别的导入格式');
      }
      const accepted = entries.filter((entry) => entry && entry.provider && entry.key && String(entry.value ?? '') !== '');
      if (!accepted.length) throw new Error('导入文件没有可写入的非空凭证项');
      let saved = 0;
      const failures = [];
      for (const entry of accepted) {
        try {
          const res = await api.put('/api/admin/credentials/save', {
            provider: String(entry.provider),
            key: String(entry.key),
            value: String(entry.value),
          });
          if (res?.status) saved += 1;
          else failures.push(`${entry.provider}.${entry.key}`);
        } catch {
          failures.push(`${entry.provider}.${entry.key}`);
        }
      }
      setImportReport(`导入完成：写入 ${saved} 项${failures.length ? `，被拒 ${failures.length} 项（${failures.join('、')}）` : ''}；新值均为草稿，请逐项测试后再启用。`);
      await refresh();
    } catch (err) {
      setImportReport(`导入失败：${String(err?.message || err)}`);
    } finally {
      setImporting(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const presentCount = useMemo(
    () => groups.reduce((sum, group) => sum + group.fields.filter((field) => field.present).length, 0),
    [groups]
  );

  return (
    <Layout>
      <PageHeader title="凭证中心" description={`已登记 ${presentCount} 项；仅显示尾部掩码，明文永不回显。`} />
      <div className="d-flex flex-wrap gap-2 mb-3">
        <Button size="sm" variant="outline-secondary" onClick={exportSanitized}>导出脱敏配置</Button>
        <Button size="sm" variant="outline-secondary" disabled={importing} onClick={() => fileRef.current?.click()}>
          {importing ? '导入中…' : '导入部署配置'}
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          aria-label="导入部署配置"
          style={{ display: 'none' }}
          onChange={(e) => importConfig(e.target.files?.[0])}
        />
        <span className="text-muted small align-self-center">导入后统一为草稿；必须逐项测试通过后才能启用。</span>
      </div>
      {importReport ? <Alert variant="info" dismissible onClose={() => setImportReport('')}>{importReport}</Alert> : null}
      {globalError ? <Alert variant="danger" dismissible onClose={() => setGlobalError('')}>{globalError}</Alert> : null}
      {loading ? <div className="p-4 text-center"><Spinner animation="border" /></div> : null}
      {!loading && groups.map((group) => (
        <Card key={group.id} className="mb-3">
          <Card.Header className="fw-semibold">{group.label}</Card.Header>
          <Card.Body className="p-0">
            <Table responsive hover className="mb-0 align-middle">
              <thead>
                <tr><th style={{ width: '30%' }}>字段</th><th style={{ width: '28%' }}>状态</th><th>操作</th></tr>
              </thead>
              <tbody>
                {group.fields.map((field) => (
                  <FieldRow key={`${group.id}.${field.key}`} group={group} field={field} onChanged={refresh} onHistory={openHistory} />
                ))}
              </tbody>
            </Table>
          </Card.Body>
        </Card>
      ))}

      <Modal show={!!historyFor} onHide={() => setHistoryFor(null)} size="lg">
        <Modal.Header closeButton><Modal.Title>变更历史{historyFor ? ` · ${historyFor.key}` : ''}</Modal.Title></Modal.Header>
        <Modal.Body>
          {historyBusy ? <Spinner animation="border" /> : (
            <Table responsive hover size="sm">
              <thead><tr><th>版本</th><th>动作</th><th>结果</th><th>说明</th><th>时间</th><th>操作</th></tr></thead>
              <tbody>
                {history.map((row) => (
                  <tr key={`${row.version}-${row.action}-${row.createdAt}`}>
                    <td>v{row.version}</td>
                    <td>{row.action}</td>
                    <td>{row.testResult || '-'}</td>
                    <td>{row.message}</td>
                    <td>{new Date(row.createdAt).toLocaleString()}</td>
                    <td>
                      <Button size="sm" variant="outline-secondary" disabled={historyBusy} onClick={() => rollback(row.version)}>回滚到此版本</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Modal.Body>
      </Modal>
    </Layout>
  );
}
