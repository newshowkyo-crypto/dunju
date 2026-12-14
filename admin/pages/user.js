import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import Layout from '../components/Layout';
import TablerIcon from '../components/TablerIcon';
import Table from '../components/Table';
import Pagination from '../components/Pagination';
import Modal from '../components/Modal';
import Switch from '../components/Switch';
import Input from '../components/Input';
import Button from '../components/Button';
import { api, API_BASE_URL } from '../lib/api';
import { i18n, uiText, operatorLocale } from '../lib/i18n';
import useLang from '../lib/useLang';
import { toast } from '../components/Toast';

const DEFAULT_AVATAR = '/media/defaultImage.23e7bd5e.png';
const avatarSrc = (path) => !path ? DEFAULT_AVATAR : path.startsWith('http') ? path : API_BASE_URL + path;

let recentList;

export default function User() {
  const router = useRouter();
  const [lang, setLang] = useLang('zh');
  const t = i18n[lang];
  const [data, setData] = useState(null);
  const [query, setQuery] = useState(null);
  const [searchInput, setSearchInput] = useState('');
  const [failed, setFailed] = useState(false);
  const [editor, setEditor] = useState(null);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const { page = 1, size = 20, search = '' } = query || {};
  const reload = () => setQuery((q) => ({ ...q }));
  const apply = (text) => {
    setSearchInput(text);
    setQuery({ search: text.trim(), size, page: 1 });
  };

  useEffect(() => {
    // Keep email searches out of URLs. Restore only the same browser history entry.
    const key = window.history.state?.key;
    const prior = key && key === recentList?.key ? recentList.query : null;
    setSearchInput(prior?.search || '');
    setQuery(prior || { page: 1, size: 20, search: '' });
  }, []);

  useEffect(() => {
    if (!query) return;
    let active = true;
    setFailed(false);
    setData(null);
    recentList = { key: window.history.state?.key, query };
    const params = new URLSearchParams({ start: page, limit: size, search: search || 'All' });
    api.get('/api/admin/user/getUsersByAdmin?' + params)
      .then((res) => {
        if (!active) return;
        if (!res?.status || !Array.isArray(res.data?.user)) throw new Error();
        const last = Math.max(1, Math.ceil(res.data.totalUsers / size));
        if (page > last) setQuery({ ...query, page: last });
        else setData(res.data);
      })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [query, page, size, search]);

  const edit = (row, block) => {
    setName(row.name || '');
    setEditor({ row, block });
    setError('');
  };
  const close = () => { if (!saving.current) setEditor(null); };
  const blockText = (row) => row.isBlock ? (uiText(lang, '解除封禁', 'Unblock')) : (uiText(lang, '封禁账号', 'Block account'));

  async function save(e) {
    e.preventDefault();
    if (!editor || saving.current) return;
    const { row, block } = editor;
    if (!block && !name.trim()) return setError(t.user.pleaseEnterName);
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      const result = block
        ? await api.put('/api/admin/user/isBlock?userId=' + row._id, { isBlocked: !row.isBlock })
        : await api.put('/api/admin/user/modifyUserInfo', { name: name.trim(), userId: row._id });
      if (!result?.status) {
        setError(uiText(lang, '保存失败，请检查账号状态。', 'Could not save. Check the account status.'));
        return;
      }
      toast.success(uiText(lang, '账号已更新', 'Account updated'));
      setEditor(null);
      reload();
    } catch {
      setError(uiText(lang, '未收到确认，请重新读取账号状态。', 'No confirmation. Reload to check the account.'));
      reload();
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  const profile = (row, path = '/viewProfile') => router.push({ pathname: path, query: { userId: row._id } });
  const columns = [
    { Header: t.common.no, Cell: ({ index }) => (page - 1) * size + index + 1 },
    {
      Header: t.user.userName,
      Cell: ({ row }) => (
        <button type="button" className="ops-user-name" onClick={() => profile(row)}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={avatarSrc(row.profilePic)} width="36" height="36" alt=""
            onError={(e) => { if (!e.currentTarget.src.endsWith(DEFAULT_AVATAR)) e.currentTarget.src = DEFAULT_AVATAR; }} />
          <span>{row.name || row._id}</span>
        </button>
      ),
    },
    { Header: t.user.uniqueId, Cell: ({ row }) => <span className="ops-user-id">{row.uniqueId || row._id}</span> },
    { Header: t.user.coins, Cell: ({ row }) => Number(row.coin).toLocaleString(operatorLocale(lang)) },
    { Header: t.user.plan, Cell: ({ row }) => row.isVip ? t.user.vip : t.user.free },
    {
      Header: uiText(lang, '注册日期', 'Joined'),
      Cell: ({ row }) => row.date ? new Date(row.date).toLocaleDateString(operatorLocale(lang)) : '—',
    },
    {
      Header: t.user.block,
      Cell: ({ row }) => (
        <Switch label={t.user.block + ' · ' + (row.name || row._id)} value={row.isBlock} onChange={() => edit(row, true)} />
      ),
    },
    {
      Header: t.common.action,
      Cell: ({ row }) => (
        <div className="action-button">
          <Button label={t.common.edit + ' · ' + row.name} btnIcon={<TablerIcon name="pencil" size={18} />} onClick={() => edit(row, false)} />
          <Button label={t.user.view + ' · ' + row.name} btnIcon={<TablerIcon name="eye" size={18} />} onClick={() => profile(row)} />
          <Button label={(uiText(lang, '交易记录', 'History')) + ' · ' + row.name} btnIcon={<TablerIcon name="history" size={18} />}
            onClick={() => profile(row, '/viewProfileHistory')} />
        </div>
      ),
    },
  ];

  return (
    <Layout t={t} lang={lang} setLang={setLang}>
      <div className="user-table ops-users">
        <div className="user-table-top">
          <h1>{t.user.userTable}{data && <span> · {data.totalUsers}</span>}</h1>
          <form className="ops-user-search" role="search" onSubmit={(e) => { e.preventDefault(); apply(searchInput); }}>
            <input type="search" maxLength={100} aria-label={t.user.searchLabel}
              placeholder={uiText(lang, '用户名、邮箱或 ID', 'Name, email or ID')}
              value={searchInput} onChange={(e) => {
                setSearchInput(e.target.value);
                if (!e.target.value && search) apply('');
              }} />
            <button className="ops-primary">{uiText(lang, '搜索', 'Search')}</button>
          </form>
        </div>
        {search && <div className="ops-filter-note">
          <span>{uiText(lang, '搜索结果', 'Results for')} · {search}</span>
          <button type="button" onClick={() => apply('')}>{uiText(lang, '清除', 'Clear')}</button>
        </div>}
        <Table columns={columns} rows={data?.user} lang={lang} loading={!data && !failed}
          error={failed && (uiText(lang, '用户列表读取失败', 'Could not load users'))} onRetry={reload}
          emptyText={search ? (uiText(lang, '没有匹配的账号', 'No matching accounts')) : t.common.noDataFound} />
        {data && <Pagination type="server" total={data.totalUsers} rowsPerPage={size} activePage={page}
          onPageChange={(next) => setQuery({ ...query, page: next })}
          onRowsPerPageChange={(n) => setQuery({ ...query, size: n, page: 1 })} lang={lang} />}
      </div>
      <Modal open={!!editor} onClose={close} width={440} title={editor?.block ? blockText(editor.row) : t.user.editUser}>
        {editor && <form className="reward-editor" onSubmit={save}>
          {editor.block ? <>
            <div><strong>{editor.row.name}</strong><br /><span className="ops-user-id">{editor.row._id}</span></div>
            <p>{editor.row.isBlock
              ? (uiText(lang, '解除后，该账号将可以重新登录。', 'This account will be able to sign in again.'))
              : (uiText(lang, '封禁后，该账号将无法登录或使用账户功能。', 'This account will lose access to sign-in and account features.'))}</p>
          </> : <Input label={t.user.userName} name="name" value={name} maxLength={60} errorMessage={error}
            onChange={(e) => { setName(e.target.value); setError(''); }} />}
          {editor.block && error && <p role="alert">{error}</p>}
          <div className="reward-line">
            <button type="button" onClick={close} disabled={busy}>{t.common.close}</button>
            <button type="submit" disabled={busy} className={editor.block && !editor.row.isBlock ? 'reward-delete' : 'reward-submit'}>
              {editor.block ? blockText(editor.row) : t.common.submit}
            </button>
          </div>
        </form>}
      </Modal>
    </Layout>
  );
}
