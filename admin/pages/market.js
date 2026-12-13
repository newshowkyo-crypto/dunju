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

// L69 后台市场与报价维护：Market（国家+语言唯一）与 OfferPrice（整数最小单位、
// 版本化生效窗口）。报价币种必须等于市场的 quoteCurrencyCode。

const EMPTY_MARKET = {
  countryCode: '',
  languageTag: '',
  quoteCurrencyCode: '',
  settlementCurrencyCode: '',
  isActive: true,
};

const EMPTY_OFFER = {
  market: '',
  productType: 'coin',
  productId: '',
  currencyCode: '',
  amountMinor: '',
  offerAmountMinor: '',
  priceVersion: '1',
  effectiveFrom: '',
  effectiveTo: '',
  isActive: true,
};

const fmtDate = (d) => {
  if (!d) return '-';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return '-';
  return dt.toLocaleString();
};

const toLocalInput = (d) => {
  if (!d) return '';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(
    dt.getHours()
  )}:${pad(dt.getMinutes())}`;
};

export default function Market() {
  const [lang, setLang] = useLang('zh');
  const t = i18n[lang];
  const [tab, setTab] = useState('market');

  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);

  const [offers, setOffers] = useState([]);
  const [coinPlans, setCoinPlans] = useState([]);
  const [vipPlans, setVipPlans] = useState([]);

  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(EMPTY_MARKET);
  const [errors, setErrors] = useState({});

  const loadMarkets = () => {
    api
      .get(`/api/admin/market/get?start=${page}&limit=${size}`)
      .then((res) => {
        if (res.status) {
          setRows(res.data || []);
          setTotal(res.total || 0);
        }
      })
      .catch((err) => toast.error(err.message));
  };

  const loadOffers = () => {
    api
      .get('/api/admin/market/offer/get')
      .then((res) => {
        if (res.status) setOffers(res.data || []);
      })
      .catch((err) => toast.error(err.message));
  };

  const loadPlans = () => {
    Promise.all([
      api.get('/api/admin/coinPlan/get?start=1&limit=1000').catch(() => ({ data: [] })),
      api.get('/api/admin/vipPlan/retriveVipPlan?start=1&limit=1000').catch(() => ({ data: [] })),
    ]).then(([coin, vip]) => {
      setCoinPlans(coin.data || []);
      setVipPlans(vip.data || []);
    });
  };

  useEffect(() => {
    loadMarkets();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, size]);

  useEffect(() => {
    loadOffers();
    loadPlans();
  }, []);

  const plans = form.productType === 'vip' ? vipPlans : coinPlans;

  const openAdd = () => {
    setEditing(null);
    setForm(tab === 'offer' ? EMPTY_OFFER : EMPTY_MARKET);
    setErrors({});
    setOpen(true);
  };

  const openEdit = (row) => {
    setEditing(row);
    if (tab === 'offer') {
      setForm({
        market: row.market?._id || row.market || '',
        productType: row.productType || 'coin',
        productId: row.productId || '',
        currencyCode: row.currencyCode || '',
        amountMinor: row.amountMinor ?? '',
        offerAmountMinor: row.offerAmountMinor ?? '',
        priceVersion: row.priceVersion ?? '1',
        effectiveFrom: toLocalInput(row.effectiveFrom),
        effectiveTo: toLocalInput(row.effectiveTo),
        isActive: row.isActive !== false,
      });
    } else {
      setForm({
        countryCode: row.countryCode || '',
        languageTag: row.languageTag || '',
        quoteCurrencyCode: row.quoteCurrencyCode || '',
        settlementCurrencyCode: row.settlementCurrencyCode || '',
        isActive: row.isActive !== false,
      });
    }
    setErrors({});
    setOpen(true);
  };

  const onChange = (name) => (e) => {
    const value = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    setForm((prev) => {
      const next = { ...prev, [name]: value };
      if (name === 'market') {
        const m = rows.find((r) => r._id === value);
        next.currencyCode = m?.quoteCurrencyCode || prev.currencyCode;
      }
      if (name === 'productType') next.productId = '';
      return next;
    });
    setErrors((prev) => ({ ...prev, [name]: '' }));
  };

  const validate = () => {
    const e = {};
    if (tab === 'market') {
      if (!/^[A-Za-z]{2}$/.test(form.countryCode.trim()))
        e.countryCode = t.market.invalidCountry;
      if (!/^[A-Za-z]{3}$/.test(form.quoteCurrencyCode.trim()))
        e.quoteCurrencyCode = t.market.invalidCurrency;
      if (!/^[A-Za-z]{3}$/.test(form.settlementCurrencyCode.trim()))
        e.settlementCurrencyCode = t.market.invalidCurrency;
    } else {
      if (!form.market) e.market = t.market.selectMarket;
      if (!form.productId) e.productId = t.market.selectProduct;
      if (!/^[A-Za-z]{3}$/.test(form.currencyCode.trim()))
        e.currencyCode = t.market.invalidCurrency;
      if (!Number.isInteger(Number(form.amountMinor)) || Number(form.amountMinor) < 0)
        e.amountMinor = t.market.amountRequired;
      const offer = Number(form.offerAmountMinor || 0);
      if (!Number.isInteger(offer) || offer < 0 || offer > Number(form.amountMinor))
        e.offerAmountMinor = t.market.offerNotAboveAmount;
      if (!Number.isInteger(Number(form.priceVersion)) || Number(form.priceVersion) < 1)
        e.priceVersion = t.market.versionRequired;
      if (
        form.effectiveFrom &&
        form.effectiveTo &&
        new Date(form.effectiveTo) <= new Date(form.effectiveFrom)
      )
        e.effectiveTo = t.market.toAfterFrom;
    }
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const handleSave = () => {
    if (!validate()) return;
    let req;
    if (tab === 'market') {
      const body = {
        countryCode: form.countryCode.trim(),
        languageTag: form.languageTag.trim(),
        quoteCurrencyCode: form.quoteCurrencyCode.trim(),
        settlementCurrencyCode: form.settlementCurrencyCode.trim(),
        isActive: !!form.isActive,
      };
      req = editing
        ? api.put(`/api/admin/market/update/${editing._id}`, body)
        : api.post('/api/admin/market/store', body);
    } else {
      const body = {
        market: form.market,
        productType: form.productType,
        productId: form.productId,
        currencyCode: form.currencyCode.trim(),
        amountMinor: Number(form.amountMinor),
        offerAmountMinor: Number(form.offerAmountMinor || 0),
        priceVersion: Number(form.priceVersion),
        effectiveFrom: form.effectiveFrom || undefined,
        effectiveTo: form.effectiveTo || undefined,
        isActive: !!form.isActive,
      };
      req = editing
        ? api.put(`/api/admin/market/offer/update/${editing._id}`, body)
        : api.post('/api/admin/market/offer/store', body);
    }
    req
      .then((res) => {
        if (res.status) {
          toast.success(res.message);
          setOpen(false);
          if (tab === 'market') loadMarkets();
          else loadOffers();
        } else {
          toast.error(res.message);
        }
      })
      .catch((err) => toast.error(err.message));
  };

  const toggleActive = (row) => {
    const base = tab === 'market' ? '/api/admin/market/handleSwitch' : null;
    if (!base) return;
    api
      .put(`${base}/${row._id}`, {})
      .then((res) => {
        if (res.status) {
          toast.success(res.message);
          loadMarkets();
          loadOffers();
        } else {
          toast.error(res.message);
        }
      })
      .catch((err) => toast.error(err.message));
  };

  const handleDelete = (row) => {
    if (!window.confirm(t.common.areYouSure)) return;
    const path =
      tab === 'market'
        ? `/api/admin/market/delete/${row._id}`
        : `/api/admin/market/offer/delete/${row._id}`;
    api
      .del(path)
      .then((res) => {
        if (res.status) {
          toast.success(res.message);
          if (tab === 'market') loadMarkets();
          else loadOffers();
        } else {
          toast.error(res.message);
        }
      })
      .catch((err) => toast.error(err.message));
  };

  const marketColumns = [
    {
      Header: t.common.no,
      body: 'no',
      Cell: ({ index }) => (
        <span className="  text-nowrap">{(page - 1) * size + parseInt(index) + 1}</span>
      ),
    },
    {
      Header: t.market.countryCode,
      body: 'countryCode',
      Cell: ({ row }) => <span className="  text-nowrap">{row.countryCode}</span>,
    },
    {
      Header: t.market.languageTag,
      body: 'languageTag',
      Cell: ({ row }) => <span className="  text-nowrap">{row.languageTag || '-'}</span>,
    },
    {
      Header: t.market.quoteCurrency,
      body: 'quoteCurrencyCode',
      Cell: ({ row }) => <span className="  text-nowrap">{row.quoteCurrencyCode}</span>,
    },
    {
      Header: t.market.settlementCurrency,
      body: 'settlementCurrencyCode',
      Cell: ({ row }) => <span className="  text-nowrap">{row.settlementCurrencyCode}</span>,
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

  const offerColumns = [
    {
      Header: t.common.no,
      body: 'no',
      Cell: ({ index }) => <span className="  text-nowrap">{parseInt(index) + 1}</span>,
    },
    {
      Header: t.market.market,
      body: 'market',
      Cell: ({ row }) => (
        <span className="  text-nowrap">
          {rows.find((m) => m._id === String(row.market?._id || row.market))?.countryCode ||
            String(row.market?.countryCode || row.market || '-')}
        </span>
      ),
    },
    {
      Header: t.market.productType,
      body: 'productType',
      Cell: ({ row }) => (
        <span className="  text-nowrap">
          {row.productType === 'vip' ? t.market.vip : t.market.coin}
        </span>
      ),
    },
    {
      Header: t.market.product,
      body: 'productId',
      Cell: ({ row }) => (
        <span className="  text-nowrap">
          {(row.productType === 'vip' ? vipPlans : coinPlans).find(
            (p) => p._id === String(row.productId)
          )?.productKey || row.productId}
        </span>
      ),
    },
    {
      Header: t.market.currency,
      body: 'currencyCode',
      Cell: ({ row }) => <span className="  text-nowrap">{row.currencyCode}</span>,
    },
    {
      Header: t.market.amountMinor,
      body: 'amountMinor',
      Cell: ({ row }) => <span className="  text-nowrap">{row.amountMinor}</span>,
    },
    {
      Header: t.market.offerAmountMinor,
      body: 'offerAmountMinor',
      Cell: ({ row }) => <span className="  text-nowrap">{row.offerAmountMinor}</span>,
    },
    {
      Header: t.market.priceVersion,
      body: 'priceVersion',
      Cell: ({ row }) => <span className="  text-nowrap">{row.priceVersion}</span>,
    },
    {
      Header: t.market.effectiveFrom,
      body: 'effectiveFrom',
      Cell: ({ row }) => <span className="  text-nowrap">{fmtDate(row.effectiveFrom)}</span>,
    },
    {
      Header: t.market.effectiveTo,
      body: 'effectiveTo',
      Cell: ({ row }) => <span className="  text-nowrap">{fmtDate(row.effectiveTo)}</span>,
    },
    {
      Header: t.common.active,
      body: 'isActive',
      Cell: ({ row }) => <span className="  text-nowrap">{row.isActive ? '✓' : '✗'}</span>,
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
                style={{
                  fontWeight: '500',
                  fontSize: '20px',
                  marginTop: '5px',
                  marginBottom: '4px',
                }}
              >
                {t.market.title}
              </h5>
            </div>
            <div className="col-6 d-flex justify-content-end align-items-center">
              <div className="btn-group me-3">
                <button
                  type="button"
                  className={`btn btn-sm ${tab === 'market' ? 'btn-primary' : 'btn-outline-secondary'}`}
                  onClick={() => setTab('market')}
                >
                  {t.market.tabMarkets}
                </button>
                <button
                  type="button"
                  className={`btn btn-sm ${tab === 'offer' ? 'btn-primary' : 'btn-outline-secondary'}`}
                  onClick={() => setTab('offer')}
                >
                  {t.market.tabOffers}
                </button>
              </div>
              <div className="ms-auto">
                <div className="new-fake-btn d-flex">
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
            columns={tab === 'market' ? marketColumns : offerColumns}
            rows={tab === 'market' ? rows : offers}
            rowKey="_id"
            colSpan={25}
            emptyText={t.common.noDataFound}
          />
          {tab === 'market' ? (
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
          ) : null}
        </div>
      </div>

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={
          editing
            ? tab === 'market'
              ? t.market.editMarket
              : t.market.editOffer
            : tab === 'market'
            ? t.market.newMarket
            : t.market.newOffer
        }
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
            {tab === 'market' ? (
              <>
                <Input
                  type="text"
                  label={t.market.countryCode}
                  name="countryCode"
                  id="countryCode"
                  value={form.countryCode}
                  onChange={onChange('countryCode')}
                  errorMessage={errors.countryCode}
                />
                <Input
                  type="text"
                  label={t.market.languageTag}
                  name="languageTag"
                  id="languageTag"
                  value={form.languageTag}
                  onChange={onChange('languageTag')}
                  errorMessage={errors.languageTag}
                />
                <Input
                  type="text"
                  label={t.market.quoteCurrency}
                  name="quoteCurrencyCode"
                  id="quoteCurrencyCode"
                  value={form.quoteCurrencyCode}
                  onChange={onChange('quoteCurrencyCode')}
                  errorMessage={errors.quoteCurrencyCode}
                />
                <Input
                  type="text"
                  label={t.market.settlementCurrency}
                  name="settlementCurrencyCode"
                  id="settlementCurrencyCode"
                  value={form.settlementCurrencyCode}
                  onChange={onChange('settlementCurrencyCode')}
                  errorMessage={errors.settlementCurrencyCode}
                />
              </>
            ) : (
              <>
                <div className="mb-3">
                  <label className="form-label">{t.market.market}</label>
                  <select
                    className="form-control"
                    value={form.market}
                    onChange={onChange('market')}
                  >
                    <option value="">{t.market.selectMarket}</option>
                    {rows.map((m) => (
                      <option key={m._id} value={m._id}>
                        {m.countryCode}
                        {m.languageTag ? ` (${m.languageTag})` : ''} - {m.quoteCurrencyCode}
                      </option>
                    ))}
                  </select>
                  {errors.market && <div className="text-danger small">{errors.market}</div>}
                </div>
                <div className="mb-3">
                  <label className="form-label">{t.market.productType}</label>
                  <select
                    className="form-control"
                    value={form.productType}
                    onChange={onChange('productType')}
                  >
                    <option value="coin">{t.market.coin}</option>
                    <option value="vip">{t.market.vip}</option>
                  </select>
                </div>
                <div className="mb-3">
                  <label className="form-label">{t.market.product}</label>
                  <select
                    className="form-control"
                    value={form.productId}
                    onChange={onChange('productId')}
                  >
                    <option value="">{t.market.selectProduct}</option>
                    {plans.map((p) => (
                      <option key={p._id} value={p._id}>
                        {p.productKey || p.tags || p._id}
                      </option>
                    ))}
                  </select>
                  {errors.productId && <div className="text-danger small">{errors.productId}</div>}
                </div>
                <Input
                  type="text"
                  label={t.market.currency}
                  name="currencyCode"
                  id="currencyCode"
                  value={form.currencyCode}
                  onChange={onChange('currencyCode')}
                  errorMessage={errors.currencyCode}
                />
                <Input
                  type="number"
                  label={t.market.amountMinor}
                  name="amountMinor"
                  id="amountMinor"
                  value={form.amountMinor}
                  onChange={onChange('amountMinor')}
                  errorMessage={errors.amountMinor}
                />
                <Input
                  type="number"
                  label={t.market.offerAmountMinor}
                  name="offerAmountMinor"
                  id="offerAmountMinor"
                  value={form.offerAmountMinor}
                  onChange={onChange('offerAmountMinor')}
                  errorMessage={errors.offerAmountMinor}
                />
                <Input
                  type="number"
                  label={t.market.priceVersion}
                  name="priceVersion"
                  id="priceVersion"
                  value={form.priceVersion}
                  onChange={onChange('priceVersion')}
                  errorMessage={errors.priceVersion}
                />
                <Input
                  type="datetime-local"
                  label={t.market.effectiveFrom}
                  name="effectiveFrom"
                  id="effectiveFrom"
                  value={form.effectiveFrom}
                  onChange={onChange('effectiveFrom')}
                  errorMessage={errors.effectiveFrom}
                />
                <Input
                  type="datetime-local"
                  label={t.market.effectiveTo}
                  name="effectiveTo"
                  id="effectiveTo"
                  value={form.effectiveTo}
                  onChange={onChange('effectiveTo')}
                  errorMessage={errors.effectiveTo}
                />
              </>
            )}
          </div>
        </form>
      </Modal>
    </Layout>
  );
}
