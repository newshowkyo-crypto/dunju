import PageHeader from './PageHeader';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import Layout from './Layout';
import Table from './Table';
import Pagination from './Pagination';
import Switch from './Switch';
import TablerIcon from './TablerIcon';
import Button from './Button';
import Modal from './Modal';
import useLang from '../lib/useLang';
import { i18n, uiText, operatorLocale } from '../lib/i18n';
import { api } from '../lib/api';
import { toast } from './Toast';

const units = ['day', 'month', 'year'];
const unit = (s) => String(s || 'month').toLowerCase().replace(/s$/, '');

export default function Plans({ kind }) {
  const vip = kind === 'vip';
  const [lang, setLang] = useLang();
  const tr = (cn, en) => uiText(lang, cn, en);
  const t = i18n[lang];
  const [result, setResult] = useState(null);
  const [failed, setFailed] = useState(false);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [revision, setRevision] = useState(0);
  const [editor, setEditor] = useState(null);
  const [draft, setDraft] = useState({});
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const refresh = () => setRevision((v) => v + 1);
  const base = '/api/admin/' + kind + 'Plan/';
  const list = base + (vip ? 'retriveVipPlan' : 'get') + '?start=' + page + '&limit=' + size;
  const update = base + (vip ? 'updateVipPlan/' : 'update/');
  const create = base + (vip ? 'storeVipPlan' : 'store');
  const title = vip ? t.plan.vipPlan : t.plan.coinPlan;
  const add = tr('新增套餐', 'Add plan');
  const current = result?.url === list ? result : null;
  const code = current?.site?.currencyCode || '';
  const scale = current?.scale;
  const step = scale === 0 ? '1' : '0.01';
  const format = (v) => Number(v || 0).toLocaleString(operatorLocale(lang), {
    minimumFractionDigits: scale ?? 0, maximumFractionDigits: scale ?? 2,
  });
  const duration = (v) => {
    const n = Number(v.validity || 0);
    const key = unit(v.validityType);
    return units.includes(key)
      ? new Intl.NumberFormat(operatorLocale(lang), { style: 'unit', unit: key, unitDisplay: 'long' }).format(n)
      : String(n);
  };
  const benefit = (v) => vip ? duration(v) : (Number(v.coin || 0) + Number(v.bonusCoin || 0)) + tr(' 金币', ' coins');
  const price = (v) => Number(v.offerPrice) || Number(v.price || 0);
  const planName = (row) => row.productKey || row._id;
  const currencyMissing = !code || scale == null;
  const { row, mode } = editor || {};
  const editing = mode === 'save';
  const verb = editing ? (row._id ? t.common.edit : add)
    : mode === 'remove' ? t.common.delete : row?.isActive ? tr('停用套餐', 'Disable plan') : tr('启用套餐', 'Enable plan');

  useEffect(() => {
    let active = true;
    setResult(null);
    setFailed(false);
    Promise.all([api.get(list), api.get('/api/admin/currency/fetchCurrency')])
      .then(([plans, currency]) => {
        if (!active) return;
        if (!plans.status || !currency.status || !Array.isArray(plans.data)) throw new Error();
        const last = Math.max(1, Math.ceil(plans.total / size));
        if (page > last) return setPage(last);
        setResult({ url: list, rows: plans.data, total: plans.total, site: currency.site, scale: currency.scale });
      }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [list, page, size, revision]);

  function planValues(input) {
    return {
      productKey: input.productKey.trim(), isActive: input.isActive,
      price: Number(input.price), offerPrice: Number(input.offerPrice),
      ...(vip ? { tags: input.tags.trim(), validity: Number(input.validity), validityType: input.validityType }
        : { coin: Number(input.coin), bonusCoin: Number(input.bonusCoin) }),
    };
  }
  function open(mode, row = {}) {
    setNotice('');
    const initial = {
      productKey: row.productKey || '', price: row.price ?? '', offerPrice: row.offerPrice || '',
      isActive: row.isActive ?? false,
      ...(vip ? { validity: row.validity ?? 1, validityType: unit(row.validityType), tags: row.tags || '' }
        : { coin: row.coin ?? '', bonusCoin: row.bonusCoin ?? 0 }),
    };
    setEditor({ row, mode, initial: planValues(initial) });
    setDraft(initial);
    setError('');
  }
  function change(key, value) {
    setError('');
    setDraft((prev) => ({ ...prev, [key]: value }));
  }
  function field(key, label, min, stepValue = '1') {
    const number = min !== undefined;
    return <label>{label}
      <input name={key} type={number ? 'number' : 'text'} value={draft[key] ?? ''} required={key !== 'offerPrice'}
        min={min} step={number ? stepValue : undefined} onChange={(e) => change(key, e.target.value)}
        autoFocus={key === 'productKey'} placeholder={key === 'offerPrice' ? tr('留空按原价', 'Optional') : undefined} />
    </label>;
  }
  async function submit(e) {
    e.preventDefault();
    if (pending.current) return;
    const values = mode === 'toggle' ? {
      isActive: !row.isActive, ...(!row.isActive && { priceCurrency: code }),
    } : planValues(draft);
    const invalid = tr('请核对商品编号、金额和权益。', 'Check the product key, prices and benefits.');
    if (editing) {
      if (!values.productKey || (vip && !values.tags)) return setError(invalid);
      if (values.offerPrice > values.price) return setError(tr('优惠价不能高于原价。', 'Discounted price exceeds the list price.'));
      if (row._id) {
        // 只写本次修改过的字段，保留其他运营刚更新的售价、权益或上下架状态。
        for (const [key, initial] of Object.entries(editor.initial)) {
          if (values[key] === initial) delete values[key];
        }
        if (!Object.keys(values).length) {
          setEditor(null);
          refresh();
          return;
        }
      }
      values.priceCurrency = code;
      if ((row.isActive || draft.isActive) && !window.confirm(
        tr('保存将立即影响在售套餐。确认继续？', 'Changes to live plans apply immediately. Continue?'))) return;
    }
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const result = mode === 'remove' ? await api.del(base + 'delete/' + row._id)
        : row._id ? await api.put(update + row._id, values) : await api.post(create, values);
      if (!result.status) {
        if (result.message === 'Currency changed') {
          setEditor(null);
          refresh();
          toast.error(tr('站点币种已变化，请核对价格后重新编辑。', 'Site currency changed. Check prices before editing again.'));
        } else if (result.message === 'Plan has offers') {
          setError(tr('该套餐仍有关联地区报价，请先移除报价或改为停用。', 'Remove existing offers first, or disable this plan.'));
        } else setError(invalid);
        return;
      }
      if (mode !== 'remove') {
        const check = await api.get(base + 'getById/' + result.data._id);
        if (!check.status || Object.entries(values).some(([k, v]) => k !== 'priceCurrency' && check.data?.[k] !== v)) throw new Error();
      }
      setEditor(null);
      refresh();
      setNotice((values.productKey || planName(row)) + ' · ' +
        (mode === 'remove' ? tr('套餐已删除', 'Plan deleted') : tr('已保存并核对套餐', 'Plan saved and verified')));
    } catch {
      setEditor(null);
      refresh();
      toast.error(tr('未收到确认，请先核对列表。', 'No confirmation. Check the list before retrying.'));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const columns = [
    { Header: tr('商品编号', 'Product key'), Cell: ({ row }) =>
      <button type="button" className="txn-open" onClick={() => open('save', row)}>{planName(row)}</button> },
    { Header: vip ? t.plan.tags : t.plan.coin, body: vip ? 'tags' : 'coin' },
    ...(!vip ? [{ Header: tr('赠币', 'Bonus'), body: 'bonusCoin' }] : []),
    { Header: vip ? t.plan.validity : tr('到账合计', 'Total granted'), Cell: ({ row }) => <strong>{benefit(row)}</strong> },
    { Header: tr('原价', 'List price'), Cell: ({ row }) => format(row.price) },
    { Header: tr('站点售价', 'Site price'), Cell: ({ row }) => <strong>{code} {format(price(row))}</strong> },
    { Header: t.common.active, Cell: ({ row }) => <Switch label={t.common.active + ' · ' + planName(row)}
      disabled={busy || (currencyMissing && !row.isActive)} value={row.isActive} onChange={() => open('toggle', row)} /> },
    { Header: t.common.action, Cell: ({ row }) => (
      <div className="action-button">
        <Button label={t.common.edit + ' · ' + planName(row)} btnIcon={<TablerIcon name="pencil" size={18} />} onClick={() => open('save', row)} />
        <Button label={t.common.delete + ' · ' + planName(row)} btnIcon={<TablerIcon name="trash" size={18} />} onClick={() => open('remove', row)} />
      </div>
    ) },
  ];

  return (
    <Layout t={t} lang={lang} setLang={setLang}>
      <PageHeader title={<>{title} · <span className="plan-count">{current?.total ?? '–'}</span></>} action={add} actionClass="plans-add"
        onAction={() => open('save')} disabled={!current || currencyMissing} />
      <section className="cfg-group plan-context">
        <div className="reward-line">
          <h2>{tr('站点报价币种', 'Site currency')} · {!current ? '—' : code || tr('未配置', 'Not configured')}</h2>
          <div>
            <Link href="/setting?tab=currency">{tr('货币设置', 'Currency settings')}</Link>
            <Link href="/market">{tr('地区报价', 'Market prices')}</Link>
          </div>
        </div>
        <p>{tr('站点价适用于未配置市场的地区。已配置市场需另设有效报价，实际支付还取决于渠道开关。',
          'Site prices apply outside configured markets. Configured markets need a live offer and an enabled payment channel.')}</p>
        {vip && current?.rows.some((r) => r.bonusCoin > 0) && <p className="reward-note">
          {tr('部分旧套餐保留赠币字段。当前会员订单仅发放会员时长。', 'Legacy bonus fields are retained. VIP orders grant membership time only.')}
        </p>}
      </section>
      {notice && <p className="ops-result" role="status">{notice}</p>}
      <div className="user-table">
        <Table columns={columns} rows={current?.rows} lang={lang} loading={!current && !failed} onRetry={refresh}
          error={failed && tr('无法读取套餐与币种', 'Could not load plans and currency')}
          emptyText={tr('暂无套餐，新增后可先停用保存，再核对地区报价。', 'No plans yet. Create a disabled plan and verify pricing before enabling it.')} />
        {current && <Pagination activePage={page} total={current.total} rowsPerPage={size} lang={lang}
          onPageChange={setPage} onRowsPerPageChange={(n) => { setPage(1); setSize(n); }} />}
      </div>
      <Modal open={!!editor} title={verb + ' · ' + title} onClose={() => !busy && setEditor(null)} width={520}>
        {editor && <form className="reward-editor plan-editor" onSubmit={submit}>
          {editing ? <>
            {field('productKey', tr('商品编号', 'Product key'))}
            <div className="plan-pair">
              {field('price', tr('原价', 'List price') + ' · ' + code, step, step)}
              {field('offerPrice', tr('优惠价', 'Offer price') + ' · ' + code, 0, step)}
            </div>
            {vip ? <>
              <div className="plan-pair">
                {field('validity', tr('会员时长', 'Duration'), 1)}
                <label>{tr('单位', 'Unit')}
                  <select name="validityType" value={draft.validityType} onChange={(e) => change('validityType', e.target.value)}>
                    {units.map((u, i) => <option key={u} value={u}>{[tr('天', 'day'), tr('月', 'month'), tr('年', 'year')][i]}</option>)}
                  </select>
                </label>
              </div>
              {field('tags', tr('会员名称', 'Membership name'))}
            </> : <div className="plan-pair">
              {field('coin', t.plan.coin, 1)}
              {field('bonusCoin', tr('赠送金币', 'Bonus coins'), 0)}
            </div>}
            <label className="cfg-toggle">
              <span>{tr('启用套餐', 'Enable plan')}</span>
              <input type="checkbox" role="switch" name="isActive" checked={draft.isActive} onChange={(e) => change('isActive', e.target.checked)} />
            </label>
            <div className="plan-preview" role="status">
              <span>{tr('站点售价', 'Site price')} · {benefit(draft)}</span>
              <strong>{code} {format(price(draft))}</strong>
            </div>
          </> : <>
            <strong>{planName(row)} · {benefit(row)} · {code} {format(price(row))}</strong>
            <p>{mode === 'remove' ? tr('删除后无法恢复套餐。历史订单保留。', 'Deleting this plan is permanent. Existing orders remain.')
              : row.isActive ? tr('停用后前台不能新购此套餐，已有权益保留。', 'Stops new sales. Existing benefits remain.')
                : tr('启用后前台将展示该套餐。请核对售价和地区报价。', 'This plan will be visible. Verify the site and market prices.')}</p>
          </>}
          {error && <p role="alert">{error}</p>}
          <div className="reward-line">
            <button type="button" disabled={busy} onClick={() => setEditor(null)}>{t.common.close}</button>
            <button type="submit" disabled={busy || (editing && currencyMissing)}
              className={mode === 'remove' ? 'reward-delete' : 'reward-submit'}>
              {editing ? tr('保存套餐', 'Save plan') : verb}
            </button>
          </div>
        </form>}
      </Modal>
    </Layout>
  );
}
