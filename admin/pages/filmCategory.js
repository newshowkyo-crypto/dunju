import { useEffect, useState } from 'react';
import Layout from '../components/Layout';
import TablerIcon from '../components/TablerIcon';
import Table from '../components/Table';
import Pagination from '../components/Pagination';
import Modal from '../components/Modal';
import Switch from '../components/Switch';
import Input from '../components/Input';
import Button from '../components/Button';
import { api } from '../lib/api';
import { i18n } from '../lib/i18n';
import useLang from '../lib/useLang';
import { toast } from '../components/Toast';

// 日期统一 DD/MM/YYYY，空值显示 '-'
const fmtDate = (d) => {
  if (!d) return '-';
  const dt = new Date(d);
  if (Number.isNaN(dt.getTime())) return '-';
  return dt.toLocaleDateString('en-GB');
};

// 原版 filmCategory：user-table-top（标题 + new-fake-btn）+ primeMain table-custom + custom-pagination
export default function FilmCategory() {
  const [lang, setLang] = useLang('zh');
  const t = i18n[lang];
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [name, setName] = useState('');
  const [error, setError] = useState('');

  const load = () => {
    api.get(`/api/admin/category/fetchCategory?start=${page}&limit=${size}`).then((res) => {
      if (res.status) {
        setRows(res.data || []);
        setTotal(res.total || 0);
      }
    });
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, size]);

  const openAdd = () => {
    setEditing(null);
    setName('');
    setError('');
    setOpen(true);
  };

  const openEdit = (row) => {
    setEditing(row);
    setName(row.name || '');
    setError('');
    setOpen(true);
  };

  const handleSave = () => {
    if (!name) {
      setError(t.film.pleaseEnterName);
      return;
    }
    const req = editing
      ? api.put(
          `/api/admin/category/updateCategory?categoryId=${editing._id}&name=${encodeURIComponent(name)}`
        )
      : api.post('/api/admin/category/createCategory', { name });
    req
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

  const toggleActive = (row) => {
    api
      .put(`/api/admin/category/modifyActiveState?categoryId=${row._id}`)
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

  const handleDelete = (row) => {
    // 原版此处使用 film.deleteCategoryWarning 作为二次确认文案
    if (!window.confirm(t.film.deleteCategoryWarning)) return;
    api
      .del(`/api/admin/category/deleteCategory?categoryId=${row._id}`)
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

  const columns = [
    {
      Header: t.common.no,
      body: 'no',
      Cell: ({ index }) => <span className="  text-nowrap">{(page - 1) * size + index + 1}</span>,
    },
    {
      Header: t.film.uniqueId,
      body: 'uniqueId',
      Cell: ({ row }) => (
        <span className="text-capitalize cursorPointer">{row.uniqueId || '-'}</span>
      ),
    },
    {
      Header: t.film.categoryName,
      body: 'name',
      Cell: ({ row }) => (
        <span
          className="text-capitalize   cursorPointer text-nowrap"
          style={{ paddingLeft: '10px' }}
        >
          {row.name || '-'}
        </span>
      ),
    },
    {
      Header: t.film.totalMovies,
      body: 'totalMovies',
      Cell: ({ row }) => (
        <span className="text-lowercase    cursorPointer">
          {row.totalMovies === 0 ? 0 : row.totalMovies || '-'}
        </span>
      ),
    },
    {
      Header: t.common.date,
      body: 'date',
      Cell: ({ row }) => (
        <span className="text-capitalize cursorPointer">{fmtDate(row.createdAt)}</span>
      ),
    },
    {
      Header: t.common.active,
      body: 'isActive',
      Cell: ({ row }) => <Switch value={row.isActive} onChange={() => toggleActive(row)} />,
    },
    {
      Header: t.common.action,
      body: 'action',
      Cell: ({ row }) => (
        <div className="action-button">
          <Button
            btnIcon={<TablerIcon name="pencil" size={18} className="text-secondary" />}
            onClick={() => openEdit(row)}
          />
          <Button
            btnIcon={<TablerIcon name="trash" size={18} className="text-secondary" />}
            onClick={() => handleDelete(row)}
          />
        </div>
      ),
    },
  ];

  return (
    <Layout t={t} lang={lang} setLang={setLang}>
      <div className="">
        <div className="userPage">
          <div className="user-table real-user mb-3">
            <div className="user-table-top">
              <div style={{ width: '100%' }}>
                <h5
                  style={{
                    fontWeight: '500',
                    fontSize: '20px',
                    marginTop: '5px',
                    marginBottom: '4px',
                  }}
                >
                  {t.film.filmCategory}
                </h5>
              </div>
              <div className="col-6 d-flex justify-content-end">
                <div className="ms-auto">
                  <div className="new-fake-btn d-flex ">
                    <button className="themeBtn text-center  " onClick={openAdd}>
                      <TablerIcon name="plus" size={20} className="" />
                      {t.film.new}
                    </button>
                  </div>
                </div>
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
                setPage(1);
                setSize(n);
              }}
              lang={lang}
            />
          </div>
        </div>
      </div>

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={editing ? t.film.editFilmCategory : t.film.addFilmCategory}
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
              onClick={handleSave}
            />
          </div>
        }
      >
        <form>
          <div className="row sound-add-box" style={{ overflowX: 'hidden' }}>
            <Input
              type="text"
              label={t.film.name}
              name="name"
              value={name}
              errorMessage={error}
              onChange={(e) => {
                setName(e.target.value);
                setError('');
              }}
            />
          </div>
        </form>
      </Modal>
    </Layout>
  );
}
