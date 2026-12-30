import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import Layout from '../components/Layout';
import TablerIcon from '../components/TablerIcon';
import Button from '../components/Button';
import Modal from '../components/Modal';
import Table from '../components/Table';
import Pagination from '../components/Pagination';
import Switch from '../components/Switch';
import MultiButton from '../components/MultiButton';
import { api } from '../lib/api';
import { i18n, uiText, operatorLocale } from '../lib/i18n';
import useLang from '../lib/useLang';

const root = '/api/admin/market/';
const localTime = (value) => {
  if (!value) return '';
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
const marketName = (row) => row ? [row.countryCode, row.languageTag].filter(Boolean).join(' · ') : '—';
const tabs = ['markets', 'offers'];

export default function Market() {
  const [lang, setLang] = useLang();
  const t = i18n[lang];
  const tr = (cn, en) => uiText(lang, cn, en);
  const router = useRouter();
  const [data, setData] = useState(null);
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [editor, setEditor] = useState(null);
  const [form, setForm] = useState({});
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const offers = router.query.tab === 'offers';
  const marketId = offers && typeof router.query.market === 'string' ? router.query.market : '';
  const filter = offers && typeof router.query.state === 'string' ? router.query.state : '';
  const size = [5, 10, 15, 20].includes(Number(router.query.size)) ? Number(router.query.size) : 20;
  const markets = data?.markets || [];
  const prices = data?.offers || [];
  const rendered = offers ? prices.filter((v) => (!marketId || v.market === marketId) && (!filter || v.state === filter)) : markets;
  const page = Math.max(1, Math.min(Math.ceil(rendered.length / size), parseInt(router.query.page, 10) || 1));
  const rows = rendered.slice((page - 1) * size, page * size);
  const { row, mode } = editor || {};
  const market = (id) => markets.find((m) => m._id === id);
  const selected = market(form.market);
  const product = (v) => data?.[v.productType]?.find((item) => item._id === v.productId);
  const productName = (v) => v?.productKey || v?.tags || v?._id || '—';
  const current = tr('生效报价', 'Live prices');
  const disabled = tr('已停用', 'Disabled');
  const stateNames = {
    live: tr('生效中', 'Live'), inactive: disabled, scheduled: tr('待生效', 'Scheduled'),
    expired: tr('已过期', 'Expired'), superseded: tr('版本被覆盖', 'Superseded'),
    secondary: tr('同国家未命中', 'Secondary market'),
    marketOff: tr('市场已停用', 'Market disabled'), productOff: tr('套餐不可用', 'Plan unavailable'),
    unapproved: tr('未开放地区', 'Unapproved region'), missingMarket: tr('缺少市场', 'Market missing'),
    mismatch: tr('报价异常', 'Price mismatch'),
  };
  const add = offers ? tr('新增报价', 'Add price') : tr('新增市场', 'Add market');
  const actionTitle = !editor ? '' : mode === 'remove' ? t.common.delete : mode === 'toggle'
    ? (row.isActive ? tr('停用', 'Disable') : tr('启用', 'Enable'))
    : row._id ? t.common.edit : add;
  const stamp = (v) => v ? new Date(v).toLocaleString(operatorLocale(lang), {
    dateStyle: 'medium', timeStyle: 'short',
  }) : '—';
  const displayPrice = (v) => !Number.isInteger(v.scale) ? '—' : v.currencyCode + ' ' +
    ((v.offerAmountMinor || v.amountMinor) / 10 ** v.scale).toFixed(v.scale);
  const offerTitle = (v) => marketName(market(v.market)) + ' · ' + productName(product(v)) + ' · v' + v.priceVersion;

  useEffect(() => {
    let active = true;
    setFailed(false);
    setData(null);
    api.get(root + 'overview').then((res) => {
      if (!res?.status || !res.data?.markets) throw new Error();
      if (active) setData(res.data);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [retry]);

  const refresh = () => setRetry((v) => v + 1);
  function changeQuery(patch) {
    setNotice('');
    setEditor(null);
    const query = { ...router.query, page: 1, ...patch };
    for (const key of Object.keys(query)) if (!query[key]) delete query[key];
    router.push({ pathname: '/market', query }, undefined, { shallow: true });
  }

  function edit(mode, row = {}) {
    setNotice('');
    setError('');
    setForm(offers ? {
      market: row.market || marketId || '', productType: row.productType || 'coin', productId: row.productId || '',
      priceVersion: row.priceVersion ?? 1,
      amount: row._id ? (row.amountMinor / 10 ** row.scale).toFixed(row.scale) : '',
      discount: row.offerAmountMinor ? (row.offerAmountMinor / 10 ** row.scale).toFixed(row.scale) : '',
      from: localTime(row.effectiveFrom), to: localTime(row.effectiveTo), isActive: row.isActive ?? true,
    } : {
      countryCode: row.countryCode || '', languageTag: row.languageTag || '',
      quoteCurrencyCode: row.quoteCurrencyCode || '', settlementCurrencyCode: row.settlementCurrencyCode || '',
      isActive: row.isActive ?? true,
    });
    setEditor({ mode, row });
  }
  const set = (key, value) => {
    setError('');
    setForm((prev) => {
      const draft = { ...prev, [key]: value };
      if (key === 'productType') draft.productId = '';
      if (key === 'market' && market(prev.market)?.quoteCurrencyCode !== market(value)?.quoteCurrencyCode) {
        draft.amount = '';
        draft.discount = '';
      }
      if (['productId', 'productType', 'market'].includes(key) && !row._id) {
        const matches = prices.filter((v) => v.market === draft.market && v.productType === draft.productType && v.productId === draft.productId);
        draft.priceVersion = matches.reduce((max, v) => Math.max(max, v.priceVersion), 0) + 1;
      }
      return draft;
    });
  };

  function field(key, label, attrs = {}) {
    return <label>{label}
      <input name={key} value={form[key]} required {...attrs} onChange={(e) => set(key, e.target.value)} />
    </label>;
  }
  const minor = (value) => Math.round(Number(value || 0) * 10 ** (selected?.scale ?? 2));
  const date = (value, original) => value && value === localTime(original) ? original : value ? new Date(value).toISOString() : null;

  async function save(event) {
    event.preventDefault();
    if (pending.current) return;
    const base = root + (offers ? 'offer/' : '');
    const removing = mode === 'remove';
    const isActive = mode === 'toggle' ? !row.isActive : form.isActive;
    let values;
    if (!removing) {
      if (mode === 'toggle') {
        values = { isActive };
      } else if (offers) {
        if (!selected || selected.scale == null || !form.productId) {
          return setError(tr('请选择可用的市场与套餐。', 'Choose a market and plan.'));
        }
        const effectiveFrom = date(form.from, row.effectiveFrom);
        const effectiveTo = date(form.to, row.effectiveTo);
        if (effectiveTo && new Date(effectiveTo) <= (effectiveFrom ? new Date(effectiveFrom) : new Date())) {
          return setError(tr('结束时间须晚于生效时间。', 'End must be later than start.'));
        }
        if (minor(form.discount) > minor(form.amount)) {
          return setError(tr('优惠价不可高于原价。', 'Discounted price exceeds the list price.'));
        }
        values = {
          market: form.market, productType: form.productType, productId: form.productId,
          currencyCode: selected.quoteCurrencyCode, amountMinor: minor(form.amount),
          offerAmountMinor: minor(form.discount), priceVersion: Number(form.priceVersion),
          effectiveFrom, effectiveTo, isActive,
        };
      } else {
        values = {
          countryCode: form.countryCode.trim().toUpperCase(), languageTag: form.languageTag.trim(),
          quoteCurrencyCode: form.quoteCurrencyCode.trim().toUpperCase(),
          settlementCurrencyCode: form.settlementCurrencyCode.trim().toUpperCase(), isActive,
        };
      }
      if (mode === 'save' && (row.isActive || isActive || !offers)) {
        const warning = offers
          ? tr('保存后将重新计算前台价格，确认继续？', 'Recalculate customer-facing pricing now?')
          : tr('配置市场后该地区不再使用站点价。停用市场或缺少有效报价都会阻止新购。确认继续？',
            'This region will no longer use site prices. A disabled market or missing offer blocks new purchases. Continue?');
        if (!window.confirm(warning)) return;
      }
    }
    pending.current = true;
    setError('');
    setBusy(true);
    try {
      // 整张表单中的价格、币种、套餐与有效期相互关联，过期后须按最新数据重新核对。
      const update = row._id && mode === 'save' ? { ...values, expectedUpdatedAt: row.updatedAt ?? null } : values;
      const res = removing ? await api.del(base + 'delete/' + row._id)
        : row._id ? await api.put(base + 'update/' + row._id, update) : await api.post(base + 'store', values);
      if (!res.status) {
        if (res.code === 'EDIT_CONFLICT') {
          setEditor(null);
          setNotice(tr('记录已更新，本次修改未保存。请核对最新内容后重新编辑。',
            'This record changed. Your edits were not saved. Review the latest values before editing again.'));
          refresh();
          return;
        }
        const reason = res.message || '';
        if (/incompatible offers|存在报价/.test(reason)) return setError(tr('请先移除关联报价，再删除市场或修改报价币种。', 'Remove linked offers before deleting or changing currency.'));
        if (/已存在/.test(reason)) return setError(tr('该国家和语言已有市场。', 'This country and language already exist.'));
        return setError(tr('未能保存，请核对配置后重试。', 'Check the settings and retry.'));
      }
      const fresh = await api.get(root + 'overview');
      if (!fresh.status) throw new Error();
      const records = offers ? fresh.data.offers : fresh.data.markets;
      const entry = records.find((v) => v._id === (row._id || res.data?._id));
      if (removing ? !!entry : !entry || Object.entries(values).some(([k, v]) => {
        if (k === 'effectiveFrom' && !v) return false;
        return (entry[k] ?? null) !== v;
      })) throw new Error();
      setData(fresh.data);
      setEditor(null);
      const label = removing ? tr('已删除', 'Deleted') : tr('已保存并核对', 'Saved and verified');
      setNotice(label + (entry && offers ? ' · ' + stateNames[entry.state] : ''));
    } catch {
      setEditor(null);
      setNotice(tr('未收到确认，请核对最新列表后再操作。', 'Confirmation unavailable. Check the list before retrying.'));
      refresh();
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const actions = [
    { Header: t.common.active, Cell: ({ row }) => (
      <Switch value={row.isActive} label={t.common.active + ' · ' + (offers ? offerTitle(row) : marketName(row))}
        onChange={() => edit('toggle', row)} />
    ) },
    { Header: t.common.action, Cell: ({ row }) => {
      const label = offers ? offerTitle(row) : marketName(row);
      return <div className="action-button">
        <Button label={t.common.edit + ' · ' + label} btnIcon={<TablerIcon name="pencil" size={18} />} onClick={() => edit('save', row)} />
        <Button label={t.common.delete + ' · ' + label} btnIcon={<TablerIcon name="trash" size={18} />} onClick={() => edit('remove', row)} />
      </div>;
    } },
  ];
  const marketColumns = [
    { Header: t.market.market, Cell: ({ row }) => <strong>{marketName(row)}</strong> },
    { Header: t.market.quoteCurrency, body: 'quoteCurrencyCode' },
    { Header: t.market.settlementCurrency, body: 'settlementCurrencyCode' },
    { Header: tr('前台匹配', 'Routing'), Cell: ({ row }) => !row.approved ? stateNames.unapproved : !row.selected ? stateNames.secondary
      : !row.isActive ? disabled : row.liveCount ? <strong className="txn-credit">{tr('已匹配', 'Matched')}</strong> : tr('缺少报价', 'No live price') },
    { Header: current, Cell: ({ row }) =>
      <button className="txn-open" onClick={() => changeQuery({ tab: 'offers', market: row._id, state: '' })}>
        {row.liveCount} · {tr('管理报价', 'Manage')}
      </button> },
    ...actions,
  ];
  const offerColumns = [
    { Header: t.market.market, Cell: ({ row }) => marketName(market(row.market)) },
    { Header: t.market.product, Cell: ({ row }) => productName(product(row)) },
    { Header: tr('报价', 'Price'), Cell: ({ row }) => <strong>{displayPrice(row)}</strong> },
    { Header: tr('版本', 'Version'), Cell: ({ row }) => 'v' + row.priceVersion },
    { Header: tr('生效状态', 'Price status'), Cell: ({ row }) =>
      <span className="txn-state" data-status={row.state === 'live' ? 'success' : row.state === 'mismatch' ? 'failed' : 'canceled'}>
        {stateNames[row.state]}
      </span> },
    { Header: tr('生效时间', 'Window'), Cell: ({ row }) => <>{stamp(row.effectiveFrom)}
      <br />{row.effectiveTo ? '→ ' + stamp(row.effectiveTo) : tr('长期', 'No end date')}</> },
    ...actions,
  ];
  const precision = selected?.scale === 0 ? '1' : '0.01';
  const options = markets.map((m) => <option key={m._id} value={m._id}>{marketName(m)} · {m.quoteCurrencyCode}</option>);

  return (
    <Layout t={t} lang={lang} setLang={setLang}>
      <div className="ops-heading">
        <h1>{t.sidebar.market}</h1>
        <button className="plans-add ops-primary" disabled={!data || (offers && !markets.length)} onClick={() => edit('save')}>
          <TablerIcon name="plus" size={18} />{add}
        </button>
      </div>
      <MultiButton options={tabs} value={offers ? 'offers' : 'markets'} label={t.sidebar.market}
        labels={[tr('地区市场', 'Markets'), tr('套餐报价', 'Prices')]}
        setValue={(tab) => changeQuery({ tab, market: '', state: '' })} />
      <section className="cfg-group plan-context">
        <div className="reward-line">
          <h2><span className="plan-count">{data ? markets.length : '–'}</span> {tr('个市场', 'markets')} · {current}{' '}
            <span className="plan-count">{data ? prices.filter((v) => v.state === 'live').length : '–'}</span>
          </h2>
          <div>
            <Link href="/coinPlan">{t.plan.coinPlan}</Link>
            <Link href="/vipPlan">{t.plan.vipPlan}</Link>
          </div>
        </div>
        <p>{tr('同一国家按创建时间匹配首个市场，语言不改变报价。已配置市场没有有效报价时不能新购。生效报价仍需可用支付渠道。',
          'The first market created per country sets pricing regardless of language. Purchases require a live offer and a payment channel.')}</p>
        {offers && <div className="market-filters">
          <select aria-label={t.market.market} value={marketId} onChange={(e) => changeQuery({ market: e.target.value })}>
            <option value="">{tr('全部市场', 'All markets')}</option>{options}
          </select>
          <select aria-label={tr('生效状态', 'Price status')} value={filter} onChange={(e) => changeQuery({ state: e.target.value })}>
            <option value="">{tr('全部状态', 'All states')}</option>
            {Object.entries(stateNames).map(([value, name]) => <option value={value} key={value}>{name}</option>)}
          </select>
        </div>}
      </section>
      {notice && <p role="status" className="ops-result">{notice}</p>}
      <div className="user-table txn-list">
        <div className="user-table-top">
          <h2>{offers ? tr('套餐报价', 'Prices') : tr('地区市场', 'Markets')}{data && ' · ' + rendered.length}</h2>
          <div className="market-refresh">
            <span>{data ? stamp(data.now) : '—'}</span>
            <button disabled={!data && !failed} onClick={() => { setNotice(''); refresh(); }}>{tr('刷新', 'Refresh')}</button>
          </div>
        </div>
        <Table rows={rows} columns={offers ? offerColumns : marketColumns} loading={!data && !failed} lang={lang}
          error={failed && tr('市场与报价加载失败', 'Could not load markets')} onRetry={refresh}
          emptyText={!markets.length ? tr('请先新增市场，再关联套餐报价。', 'Add a market before setting prices.')
            : tr('当前范围内没有报价', 'No offers match the current filters')} />
        <Pagination activePage={page} total={rendered.length} rowsPerPage={size} lang={lang}
          onPageChange={(n) => changeQuery({ page: n })} onRowsPerPageChange={(n) => changeQuery({ size: n })} />
      </div>
      <Modal open={!!editor} title={actionTitle} width={550} onClose={() => !busy && setEditor(null)}>
        {editor && <form className="reward-editor plan-editor market-editor" onSubmit={save}>
          {mode !== 'save' ? <>
            <strong>{offers ? offerTitle(row) + ' · ' + displayPrice(row) : marketName(row)}</strong>
            <p>{offers ? tr('操作后前台将使用生效期内的最高版本。没有可用版本时，该地区无法购买此套餐。',
              'The highest live version will be used. Without one, this plan cannot be purchased in this market.')
              : mode === 'remove' ? tr('删除可能使该地区切换到其他市场或站点价。确认删除？',
                'Deletion can switch this region to another market or site prices. Continue?')
                : tr('停用会阻止当前市场的新购。启用后需要有效报价。', 'Disabling blocks new sales. Enabling requires live offers.')}</p>
          </> : <>
            {!offers ? <>
              <div className="plan-pair">
                {field('countryCode', t.market.countryCode, { pattern: '[A-Za-z]{2}', placeholder: 'US', maxLength: 2, autoFocus: true })}
                {field('languageTag', t.market.languageTag, { required: false, placeholder: 'en-US', maxLength: 35 })}
              </div>
              <div className="plan-pair">
                {field('quoteCurrencyCode', t.market.quoteCurrency, { pattern: '[A-Za-z]{3}', placeholder: 'USD', maxLength: 3 })}
                {field('settlementCurrencyCode', t.market.settlementCurrency, { pattern: '[A-Za-z]{3}', placeholder: 'USD', maxLength: 3 })}
              </div>
              <p>{tr('同一国家仅匹配最早创建的市场。切换报价币种前需处理关联报价。',
                'Only the first market per country is matched. Remove linked prices before changing currency.')}</p>
            </> : <>
              <label>{t.market.market}
                <select name="market" required value={form.market} onChange={(e) => set('market', e.target.value)}>
                  <option value="">{t.market.selectMarket}</option>{options}
                </select>
              </label>
              <div className="plan-pair market-products">
                <label>{t.market.productType}
                  <select name="productType" value={form.productType} onChange={(e) => set('productType', e.target.value)}>
                    <option value="coin">{t.plan.coinPlan}</option><option value="vip">{t.plan.vipPlan}</option>
                  </select>
                </label>
                <label>{t.market.product}
                  <select name="productId" required value={form.productId} onChange={(e) => set('productId', e.target.value)}>
                    <option value="">{t.market.selectProduct}</option>
                    {data[form.productType].map((v) => <option key={v._id} value={v._id}>
                      {productName(v)}{v.isActive ? '' : ' · ' + disabled}
                    </option>)}
                  </select>
                </label>
              </div>
              <div className="plan-pair">
                {field('amount', tr('原价', 'List price') + ' · ' + (selected?.quoteCurrencyCode || '—'),
                  { type: 'number', step: precision, min: precision, disabled: !selected })}
                {field('discount', tr('优惠价', 'Sale price') + ' · ' + (selected?.quoteCurrencyCode || '—'),
                  { type: 'number', step: precision, min: '0', required: false, disabled: !selected })}
              </div>
              <div className="plan-pair market-time">
                {field('from', tr('开始时间', 'Start'), { type: 'datetime-local', required: false })}
                {field('to', tr('结束时间', 'End'), { type: 'datetime-local', required: false })}
              </div>
              <small>{tr('使用浏览器时区，留空表示立即开始或长期有效。', 'Browser time zone. Leave blank for now or no end date.')}</small>
              {field('priceVersion', tr('版本号 · 优先使用生效期内的最高版本', 'Version · highest live version wins'), { type: 'number', min: 1, step: 1 })}
              {selected && <div className="plan-preview" role="status">
                <span>{tr('报价预览', 'Price preview')}</span>
                <strong>{displayPrice({ scale: selected.scale, currencyCode: selected.quoteCurrencyCode,
                  amountMinor: minor(form.amount), offerAmountMinor: minor(form.discount) })}</strong>
              </div>}
            </>}
            <label className="cfg-toggle">
              <span>{t.common.active}</span>
              <input type="checkbox" role="switch" name="isActive" checked={form.isActive} onChange={(e) => set('isActive', e.target.checked)} />
            </label>
          </>}
          {error && <p role="alert">{error}</p>}
          <div className="reward-line">
            <button type="button" onClick={() => setEditor(null)} disabled={busy}>{t.common.close}</button>
            <button className={mode === 'remove' ? 'reward-delete' : 'reward-submit'} disabled={busy} type="submit">
              {mode === 'save' ? tr('保存', 'Save') : actionTitle}
            </button>
          </div>
        </form>}
      </Modal>
    </Layout>
  );
}
