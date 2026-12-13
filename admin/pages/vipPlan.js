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

// 日期显示 DD/MM/YYYY，空值 -
const fmtDate = (d) => {
  if (!d) return '-';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return '-';
  return dt.toLocaleDateString('en-GB');
};

const EMPTY_FORM = {
  productKey: '',
  tags: '',
  price: '',
  offerPrice: '',
  validity: '',
  validityType: '',
};

// [推测] 原版弹窗 selectData 仅 ["month","year"]，此处按原版处理
const VALIDITY_TYPES = ['month', 'year'];

export default function VipPlan() {
  const [lang, setLang] = useLang('zh');
  const t = i18n[lang];
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [errors, setErrors] = useState({});
  // L24：后台价格与站点报价币种同口径（默认币种）
  const [siteCurrency, setSiteCurrency] = useState('');

  const loadCurrency = () =>
    api
      .get('/api/admin/currency/fetchCurrency')
      .then((res) => {
        const def = (res.data || []).find((c) => c.isDefault);
        setSiteCurrency(def?.currencyCode || '');
      })
      .catch(() => setSiteCurrency(''));

  const load = () => {
    api
      .get(`/api/admin/vipPlan/retriveVipPlan?start=${page}&limit=${size}`)
      .then((res) => {
        if (res.status) {
          setRows(res.data || []);
          setTotal(res.total || 0);
        }
      })
      .catch((err) => toast.error(err.message));
  };

  useEffect(() => {
    load();
    loadCurrency();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, size]);

  const toggleActive = (row) => {
    api
      .put(`/api/admin/vipPlan/isActiveOrNot?vipPlanId=${row._id}`, {})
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
      .del(`/api/admin/vipPlan/delete/${row._id}`)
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

  const openAdd = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setErrors({});
    setOpen(true);
  };

  const openEdit = (row) => {
    setEditing(row);
    setForm({
      productKey: row.productKey || '',
      tags: row.tags || '',
      price: row.price ?? '',
      offerPrice: row.offerPrice ?? '',
      validity: row.validity ?? '',
      validityType: row.validityType || '',
    });
    setErrors({});
    setOpen(true);
  };

  const onChange = (name) => (e) => {
    setForm({ ...form, [name]: e.target.value });
    setErrors({ ...errors, [name]: '' });
  };

  const validate = () => {
    const e = {};
    if (!form.offerPrice) e.offerPrice = t.plan.pleaseEnterOfferPrice;
    if (!form.price) e.price = t.plan.pleaseEnterAmount;
    // [推测] 原版为 offerPrice > price 报错；此处按“优惠价必须小于价格”处理
    if (form.offerPrice && form.price && Number(form.offerPrice) >= Number(form.price))
      e.offerPrice = t.plan.offerPriceLessThanAmount;
    if (!form.validity) e.validity = t.plan.pleaseEnterValidity;
    if (!form.validityType) e.validityType = t.plan.pleaseSelectValidityType;
    if (!form.productKey) e.productKey = t.plan.pleaseEnterProductKey;
    if (!form.tags) e.tags = t.plan.pleaseEnterTags;
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const handleSave = () => {
    if (!validate()) return;
    const body = {
      offerPrice: Number(form.offerPrice),
      price: Number(form.price),
      validityType: form.validityType,
      validity: Number(form.validity),
      productKey: form.productKey,
      tags: form.tags,
      vipPlanId: editing ? editing._id : undefined,
    };
    const req = editing
      ? api.put(`/api/admin/vipPlan/updateVipPlan/${editing._id}`, body)
      : api.post('/api/admin/vipPlan/storeVipPlan', body);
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

  const columns = [
    {
      Header: t.common.no,
      body: 'no',
      Cell: ({ index }) => (
        <span className="  text-nowrap">{(page - 1) * size + parseInt(index) + 1}</span>
      ),
    },
    {
      Header: t.plan.productKey,
      body: 'productKey',
      Cell: ({ row }) => <span className="  text-nowrap">{row.productKey}</span>,
    },
    {
      Header: t.plan.tags,
      body: 'tags',
      Cell: ({ row }) => <span className="  text-nowrap">{row.tags}</span>,
    },
    {
      Header: siteCurrency ? `${t.plan.price} (${siteCurrency})` : t.plan.price,
      body: 'price',
      Cell: ({ row }) => <span className="  text-nowrap">{row.price}</span>,
    },
    {
      Header: siteCurrency ? `${t.plan.offerPrice} (${siteCurrency})` : t.plan.offerPrice,
      body: 'offerPrice',
      Cell: ({ row }) => <span className="  text-nowrap">{row.offerPrice}</span>,
    },
    {
      Header: t.plan.validity,
      body: 'validity',
      Cell: ({ row }) => <span className="  text-nowrap">{row.validity}</span>,
    },
    {
      Header: t.plan.validityType,
      body: 'validityType',
      Cell: ({ row }) => <span className="  text-nowrap">{row.validityType}</span>,
    },
    {
      Header: t.common.date,
      body: 'createdAt',
      Cell: ({ row }) => <span className="  text-nowrap">{fmtDate(row.createdAt)}</span>,
    },
    {
      Header: t.common.active,
      body: 'isActive',
      Cell: ({ row }) => <Switch label={t.common.active + ' · ' + (row.name || row.code || row._id)} value={row.isActive} onChange={() => toggleActive(row)} />,
    },
    {
      Header: t.common.action,
      body: 'action',
      Cell: ({ row }) => (
        <div className="action-button">
          <Button
            label={t.common.edit + ' · ' + (row.name || row.title || row.productKey || row.code || row._id)}
            btnIcon={<TablerIcon name="pencil" size={18} className="text-secondary" />}
            onClick={() => openEdit(row)}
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
      <div className="userPage">
        <div className="user-table real-user mb-3">
          <div className="user-table-top">
            <div style={{ width: '100%' }}>
              <h5
                style={{ fontWeight: '500', fontSize: '20px', marginTop: '5px', marginBottom: '4px' }}
              >
                {t.plan.vipPlan}
              </h5>
            </div>
            <div className="col-6 d-flex justify-content-end">
              <div className="ms-auto">
                <div className="new-fake-btn d-flex ">
                  <Button
                    btnIcon={<TablerIcon name="plus" size={20} className="" />}
                    btnName={t.plan.new}
                    onClick={openAdd}
                  />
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
        title={editing ? t.plan.editVipPlan : t.plan.addVipPlan}
        footer={
          <div className="m-3 d-flex justify-content-end">
            <Button btnName={t.common.close} newClass="close-model-btn" onClick={() => setOpen(false)} />
            <Button
              btnName={t.common.submit}
              type="button"
              newClass="submit-btn"
              style={{ borderRadius: '0.5rem', width: '80px', marginLeft: '10px' }}
              onClick={handleSave}
            />
          </div>
        }
      >
        <form>
          <div className="row sound-add-box" style={{ overflowX: 'hidden' }}>
            <Input
              type="number"
              label={t.plan.offerPrice}
              name="offerPrice"
              id="offerPrice"
              value={form.offerPrice}
              onChange={onChange('offerPrice')}
              errorMessage={errors.offerPrice}
            />
            <Input
              type="number"
              label={t.plan.price}
              name="price"
              id="price"
              value={form.price}
              onChange={onChange('price')}
              errorMessage={errors.price}
            />
            <Input
              type="number"
              label={t.plan.validity}
              name="validity"
              id="validity"
              value={form.validity}
              onChange={onChange('validity')}
              errorMessage={errors.validity}
            />
            <div className="selector-custom">
              <label htmlFor="validityType" className="label-selector-custom m-0">
                {t.plan.validityType}
              </label>
              <div style={{ minWidth: 120 }} className="form-group">
                <div className="form-outline w-100">
                  <select
                    id="formControlLg"
                    className="form-select py-2 text-capitalize"
                    value={form.validityType || ''}
                    onChange={onChange('validityType')}
                    style={{ borderRadius: '5px', maxHeight: '200px' }}
                  >
                    <option value="" disabled>
                      {t.plan.selectValidityType}
                    </option>
                    {VALIDITY_TYPES.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {errors.validityType && <p className="errorMessage">{errors.validityType}</p>}
            </div>
            <Input
              newClass="mt-3"
              type="text"
              label={t.plan.tags}
              name="tags"
              id="tags"
              value={form.tags}
              onChange={onChange('tags')}
              errorMessage={errors.tags}
            />
            <Input
              type="text"
              label={t.plan.productKey}
              name="productKey"
              id="productKey"
              value={form.productKey}
              onChange={onChange('productKey')}
              errorMessage={errors.productKey}
            />
          </div>
        </form>
      </Modal>
    </Layout>
  );
}
