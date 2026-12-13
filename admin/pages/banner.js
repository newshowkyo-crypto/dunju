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

// 原版 banner 页：客户端分页，图片 = API_BASE + row.image
export default function Banner() {
  const router = useRouter();
  const [lang, setLang] = useLang('zh');
  const t = i18n[lang];
  const [rows, setRows] = useState([]);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [total, setTotal] = useState(0);
  const [open, setOpen] = useState(false);
  const [image, setImage] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [editing, setEditing] = useState(null);

  const load = () => {
    api.get('/api/admin/banner/getBanner').then((res) => {
      if (res.status) {
        const all = res.data || [];
        setTotal(all.length);
        const start = (page - 1) * size;
        setRows(all.slice(start, start + size));
      }
    });
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, size]);

  const toggleActive = (row) => {
    api
      .patch(`/api/admin/banner/isActive?bannerId=${row._id}`)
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
    if (!window.confirm(t.common.areYouSure)) return;
    api
      .del(`/api/admin/banner/deleteBanner?bannerId=${row._id}`)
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

  const handleSave = () => {
    if (!image) {
      toast.error('Please upload image');
      return;
    }
    const body = { image, isActive };
    const req = editing
      ? api.patch(`/api/admin/banner/updateBanner?bannerId=${editing._id}`, body)
      : api.post('/api/admin/banner/createBanner', body);
    req
      .then((res) => {
        if (res.status) {
          toast.success(res.message);
          setOpen(false);
          setImage('');
          setEditing(null);
          load();
        } else {
          toast.error(res.message);
        }
      })
      .catch((err) => toast.error(err.message));
  };

  const onUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const fd = new FormData();
    fd.append('folderStructure', 'LumeDrama/admin/banner');
    fd.append('keyName', file.name);
    fd.append('content', file);
    api
      .upload('/api/admin/file/upload-file', fd)
      .then((res) => {
        if (res.status && res.url) {
          setImage(res.url);
        } else {
          toast.error(res.message || 'Upload failed');
        }
      })
      .catch((err) => toast.error(err.message));
  };

  const columns = [
    {
      Header: t.common.no,
      Cell: ({ index }) => (
        <span>{(page - 1) * size + index + 1}</span>
      ),
    },
    {
      Header: t.banner.image,
      Cell: ({ row }) => (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={`${API_BASE_URL}${row.image}`}
          alt="banner"
          width={200}
          height={100}
          style={{ borderRadius: 8 }}
        />
      ),
    },
    {
      Header: t.banner.isActive,
      body: 'isActive',
      Cell: ({ row }) => (
        <Switch label={t.common.active + ' · ' + (row.name || row.code || row._id)} value={row.isActive} onChange={() => toggleActive(row)} />
      ),
    },
    {
      Header: t.common.action,
      Cell: ({ row }) => (
        <div className="action-button">
          <Button
            label={t.common.edit + ' · ' + (row.name || row.title || row.productKey || row.code || row._id)}
            btnIcon={<TablerIcon name="pencil" size={18} className="text-secondary" />}
            onClick={() => {}}
          />
          <Button
            label={t.common.delete + ' · ' + (row.name || row.title || row.productKey || row.code || row._id)}
            btnIcon={<TablerIcon name="trash" size={18} className="text-secondary" />}
            onClick={() => handleDelete(row)}
          />
        </div>
      ),
    },
  ];

  return (
    <Layout t={t} lang={lang} setLang={setLang}>
      <div className="userTable" style={{ padding: 20 }}>
        <div>
          <div className="row align-items-center" style={{ color: 'white' }}>
            <div className="text-black col-12"></div>
            <div className="d-flex align-items-center justify-content-between mt-3"></div>
          </div>
        </div>
        <div className="betBox">
          <div className="col-12 col-sm-6 col-md-6 col-lg-6 mt-2 m-sm-0 new-fake-btn px-3">
            <button
              className="themeBtn text-center  "
              onClick={() => {
                setEditing(null);
                setImage('');
                setIsActive(true);
                setOpen(true);
              }}
            >
              <TablerIcon name="plus" size={20} className="" />
              {t.banner.new}
            </button>
          </div>
        </div>
        <div className="mt-3">
          <Table columns={columns} rows={rows} colSpan={16} emptyText={t.common.noDataFound} />
          <div className="mt-3">
            <Pagination
              type="client"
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
      </div>

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={editing ? 'Edit Banner' : t.banner.new}
        footer={
          <div className="m-3 d-flex justify-content-end">
            <Button btnName={t.common.close} newClass="close-model-btn" onClick={() => setOpen(false)} />
            <Button
              btnName={t.common.submit}
              newClass="submit-btn"
              style={{ borderRadius: '0.5rem', width: '80px', marginLeft: 10 }}
              onClick={handleSave}
            />
          </div>
        }
      >
        <form>
          <div className="row sound-add-box" style={{ overflowX: 'hidden' }}>
            <div className="mb-3">
              <label className="m-0">{t.banner.image}</label>
              <input type="file" accept="image/*" className="form-control" onChange={onUpload} />
              {image && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={`${API_BASE_URL}${image}`}
                  alt="preview"
                  width={200}
                  height={100}
                  style={{ borderRadius: 8, marginTop: 8 }}
                />
              )}
            </div>
            <div className="mb-3">
              <label className="m-0">{t.banner.isActive}</label>
              <Switch label={t.common.active} value={isActive} onChange={(e) => setIsActive(e.target.checked)} />
            </div>
          </div>
        </form>
      </Modal>
    </Layout>
  );
}
