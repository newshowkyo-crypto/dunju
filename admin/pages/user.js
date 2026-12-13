import { useEffect, useState } from 'react';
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
import { i18n } from '../lib/i18n';
import useLang from '../lib/useLang';
import { toast } from '../components/Toast';

const DEFAULT_AVATAR = '/media/defaultImage.23e7bd5e.png';

// 原版 moment(row.date).format('DD/MM/YYYY')；复刻版无 moment，用原生 Date 等价实现
const fmtDate = (d) => {
  if (!d) return '-';
  const dt = new Date(d);
  if (Number.isNaN(dt.getTime())) return '-';
  return dt.toLocaleDateString('en-GB');
};

const avatarSrc = (p) => {
  if (!p) return DEFAULT_AVATAR;
  return p.startsWith('http') ? p : API_BASE_URL + p;
};

export default function User() {
  const router = useRouter();
  const [lang, setLang] = useLang('zh');
  const t = i18n[lang];

  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('All');
  const [refresh, setRefresh] = useState(0);

  const [open, setOpen] = useState(false);
  const [editId, setEditId] = useState('');
  const [editName, setEditName] = useState('');
  const [errors, setErrors] = useState({});

  const load = (p = page, s = size, q = search) => {
    // 注意：后端以 'All'（首字母大写）作为「不筛选」哨兵，这里不能再 toLowerCase，
    // 否则 'All' → 'all' 会被当成搜索词，导致列表恒为空
    const term = q && q.trim() ? q.trim() : 'All';
    api
      .get(
        `/api/admin/user/getUsersByAdmin?start=${p}&limit=${s}&search=${encodeURIComponent(
          term
        )}`
      )
      .then((res) => {
        if (res.status) {
          setRows(res.data?.user || []);
          setTotal(res.data?.totalUsers || 0);
        } else {
          toast.error(res.message);
        }
      })
      .catch((err) => toast.error(err.message));
  };

  useEffect(() => {
    load(page, size, search);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, size, search, refresh]);

  // 原版 onKeyPress：回车触发搜索（空值回退 All）
  const onSearchKey = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const term = searchInput.trim() ? searchInput.trim() : 'All';
      setPage(1);
      setSearch(term);
      setRefresh((r) => r + 1);
    }
  };

  const toggleBlock = (row) => {
    api
      .put(`/api/admin/user/isBlock?userId=${row._id}`)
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

  const openEdit = (row) => {
    setEditId(row._id);
    setEditName(row.name || '');
    setErrors({});
    setOpen(true);
  };

  const submitEdit = () => {
    const e = {};
    if (!editName.trim()) e.name = t.user.pleaseEnterName;
    setErrors(e);
    if (Object.keys(e).length) return;
    api
      .put('/api/admin/user/modifyUserInfo', { name: editName.trim(), userId: editId })
      .then((res) => {
        if (res.status) {
          toast.success(res.message);
          setOpen(false);
          load();
        } else {
          toast.error(res.message);
        }
      })
      .catch((err) => toast.error(err.message));
  };

  const columns = [
    {
      Header: t.common.no,
      Cell: ({ index }) => (
        <span className="  text-nowrap">{(page - 1) * size + index + 1}</span>
      ),
    },
    {
      Header: t.user.userName,
      Cell: ({ row }) => (
        <div
          className="d-flex align-items-center justify-content-start"
          style={{ cursor: 'pointer' }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={avatarSrc(row.profilePic)}
            width="50px"
            height="50px"
            alt=""
            onError={(e) => {
              e.currentTarget.src = DEFAULT_AVATAR;
            }}
          />
          <span
            className="text-capitalize cursorPointer text-nowrap"
            style={{ paddingLeft: '10px' }}
          >
            {row.name || '-'}
          </span>
        </div>
      ),
    },
    {
      Header: t.user.uniqueId,
      Cell: ({ row }) => (
        <span className="text-capitalize cursorPointer">{row.uniqueId || '-'}</span>
      ),
    },
    {
      Header: t.user.coins,
      Cell: ({ row }) => (
        <span className="text-lowercase cursorPointer">{row.coin ?? '-'}</span>
      ),
    },
    {
      Header: t.user.plan,
      Cell: ({ row }) => (
        <span className="text-lowercase cursorPointer">
          {/* 原版读 isVipPlan；复刻 API 返回 isVip，这里两者兼容 */}
          {row.isVip ?? row.isVipPlan ? t.user.vip : t.user.free}
        </span>
      ),
    },
    {
      Header: t.common.date,
      Cell: ({ row }) => (
        <span className="text-capitalize cursorPointer">{fmtDate(row.date)}</span>
      ),
    },
    {
      Header: t.user.block,
      Cell: ({ row }) => <Switch label={t.user.block + ' · ' + (row.name || row._id)} value={row.isBlock} onChange={() => toggleBlock(row)} />,
    },
    {
      Header: t.common.action,
      Cell: ({ row }) => (
        <div className="action-button">
          <Button
            btnIcon={<TablerIcon name="pencil" size={18} className="text-secondary" />}
            onClick={() => openEdit(row)}
          />
          <Button
            btnIcon={<TablerIcon name="eye" size={18} className="text-secondary" />}
            onClick={() =>
              router.push({ pathname: '/viewProfile', query: { userId: row._id } })
            }
          />
          {/* 原版第 3 个操作是 history 图标 → viewProfileHistory（非删除） */}
          <Button
            btnIcon={<TablerIcon name="history" size={18} className="text-secondary" />}
            onClick={() =>
              router.push({
                pathname: '/viewProfileHistory',
                query: { userId: row._id },
              })
            }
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
            <div style={{ width: '100%' }}>
              <h5
                style={{
                  fontWeight: 500,
                  fontSize: 20,
                  marginTop: 5,
                  marginBottom: 4,
                }}
              >
                {t.user.realUser}
              </h5>
            </div>
            <div
              className="prime-input search-input-box searching-box m-0 undefined"
              style={{ width: 300 }}
            >
              <input
                className="form-input searchBarBorderr"
                aria-label={t.user.searchHere}
                placeholder={t.user.searchHere}
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                onKeyDown={onSearchKey}
              />
            </div>
          </div>

          <Table
            columns={columns}
            rows={rows}
            rowKey="_id"
            colSpan={25}
            emptyText={t.common.noDataFound}
          />

          <Pagination
            type="server"
            total={total}
            rowsPerPage={size}
            activePage={page}
            onPageChange={setPage}
            onRowsPerPageChange={(n) => {
              setSize(n);
              setPage(1);
            }}
            lang={lang}
          />
        </div>
      </div>

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={t.user.editUser}
        footer={
          <div className="m-3 d-flex justify-content-end">
            <Button
              btnName={t.common.close}
              newClass="close-model-btn"
              onClick={() => setOpen(false)}
            />
            <Button
              btnName={t.common.submit}
              type="button"
              newClass="submit-btn"
              style={{ borderRadius: '0.5rem', width: '80px', marginLeft: 10 }}
              onClick={submitEdit}
            />
          </div>
        }
      >
        <form>
          <div className="row sound-add-box" style={{ overflowX: 'hidden' }}>
            <Input
              type="text"
              label={t.user.name}
              name="name"
              value={editName}
              errorMessage={errors.name}
              onChange={(e) => {
                setEditName(e.target.value);
                setErrors((p) => ({ ...p, name: '' }));
              }}
            />
          </div>
        </form>
      </Modal>
    </Layout>
  );
}
