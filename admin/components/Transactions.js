import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import Layout from './Layout';
import Table from './Table';
import Pagination from './Pagination';
import MultiButton from './MultiButton';
import Modal from './Modal';
import TablerIcon from './TablerIcon';
import { api } from '../lib/api';
import { i18n, uiText, operatorLocale } from '../lib/i18n';
import useLang from '../lib/useLang';

const tabs = ['orders', 'payments', 'coins'];
const statuses = ['success', 'refunded', 'pending', 'processing', 'failed', 'canceled'];
const sizes = [5, 10, 15, 20];
const clean = (s) => typeof s === 'string' ? s.trim() : '';

export default function Transactions({ accountOnly = false, coinOnly = false }) {
  const router = useRouter();
  const [lang, setLang] = useLang('zh');
  const tr = (cn, en) => uiText(lang, cn, en);
  const t = i18n[lang];
  const locale = operatorLocale(lang);
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState(null);
  const [detail, setDetail] = useState(null);
  const [invalid, setInvalid] = useState(false);
  const q = router.query;
  const userId = clean(q.userId);
  const scoped = /^[a-f0-9]{24}$/i.test(userId);
  const missingUser = (accountOnly || q.userId !== undefined) && !scoped;
  const options = scoped && !coinOnly ? tabs : tabs.slice(0, 2);
  const kind = options.includes(q.kind) ? q.kind : accountOnly && !coinOnly ? 'coins' : 'orders';
  const orders = kind === 'orders';
  const coins = kind === 'coins';
  const page = Math.max(1, parseInt(q.page, 10) || 1);
  const size = sizes.includes(Number(q.size)) ? Number(q.size) : 20;
  const status = orders && statuses.includes(q.status) ? q.status : '';
  const productType = coinOnly ? 'coin' : !coins && ['coin', 'vip'].includes(q.productType) ? q.productType : '';
  const startDate = clean(q.startDate);
  const endDate = clean(q.endDate);
  const reference = orders ? clean(q.reference) : '';
  const params = new URLSearchParams({ start: page, limit: size });
  if (scoped) params.set('userId', userId);
  if (!orders) params.set('kind', kind);
  if (status) params.set('status', status);
  if (productType) params.set('productType', productType);
  if (reference) params.set('reference', reference);
  if (startDate || endDate) {
    params.set('startDate', startDate);
    params.set('endDate', endDate);
  }
  const url = '/api/admin/' + (orders ? 'finance/orders?' : 'history/entries?') + params;
  const data = result?.url === url ? result.data : null;
  const failed = result?.url === url && !data;
  const stateNames = uiText(lang, ['已支付', '已退款', '待支付', '处理中', '失败', '已取消'], ['Paid', 'Refunded', 'Pending', 'Processing', 'Failed', 'Canceled']);
  const title = tr('订单记录', 'Orders');
  const paymentsTitle = tr('权益发放流水', 'Benefit entries');
  const coinTitle = tr('金币流水', 'Coin ledger');
  const productLabel = (type) => type === 'coin' ? t.plan.coinPlan : type === 'vip' ? t.plan.vipPlan : '—';
  const eventNames = uiText(lang, ['签到奖励', '广告奖励', '注册奖励', '邀请奖励', '金币套餐', '单集解锁', '自动解锁', '观看扣费'], ['Check-in', 'Ad', 'Registration', 'Referral', 'Coin plan', 'Episode', 'Auto-unlock', 'Video']);
  const currency = (row, key) => {
    if (!Number.isInteger(row.scale) || row[key] == null) return '—';
    return (row[key] / 10 ** row.scale).toLocaleString(locale, {
      minimumFractionDigits: row.scale, maximumFractionDigits: row.scale,
    });
  };
  const date = (time) => time ? new Date(time).toISOString().slice(0, 16).replace('T', ' ') : '—';
  const orderId = (row) => row.uniqueId || row.paymentIntentId || row._id;
  const price = (row, key) => row.recognized && row.scale != null
    ? row.currencyCode + ' ' + currency(row, key) : '—';
  const retry = () => setAttempt((v) => v + 1);

  useEffect(() => {
    if (!router.isReady || missingUser) return;
    let active = true;
    setResult(null);
    setInvalid(false);
    setDetail(null);
    api.get(url).then((res) => {
      if (!active) return;
      if (!res?.status || !Array.isArray(res.data?.rows)) throw new Error();
      setResult({ url, data: res.data });
    }).catch(() => { if (active) setResult({ url }); });
    return () => { active = false; };
  }, [url, attempt, router.isReady, missingUser]);

  function update(changes) {
    const query = { ...q, page: 1, ...changes };
    for (const k of Object.keys(query)) if (!query[k]) delete query[k];
    setInvalid(false);
    router.push({ pathname: router.pathname, query }, undefined, { shallow: true, scroll: false })
      .then((done) => {
        if (done && changes.page) document.querySelector('.txn-list')?.scrollIntoView({ block: 'start' });
      });
  }

  function search(e) {
    e.preventDefault();
    const values = Object.fromEntries(new FormData(e.currentTarget));
    if (values.startDate || values.endDate) {
      const span = (Date.parse(values.endDate) - Date.parse(values.startDate)) / 86400000;
      if (!Number.isFinite(span) || span < 0 || span >= 92) return setInvalid(true);
    }
    if (values.reference) values.reference = values.reference.trim();
    // 相同条件下查询仍需回读最新的支付状态和净额。
    if (page === 1 && Object.entries(values).every(([key, value]) => value === (params.get(key) || ''))) {
      return retry();
    }
    update(values);
  }

  function account(row) {
    return row.user ? <Link className="ops-user-name" href={{ pathname: '/viewProfile', query: { userId: row.user } }}>
      {row.name || row.user}
    </Link> : '—';
  }
  function badge(row) {
    const partial = row.refundedMinor > 0 && row.status === 'success';
    return <span className="txn-state" data-status={partial ? 'refunded' : row.status}>
      {!orders && row.status === 'success' ? tr('已发放', 'Granted') : partial
        ? tr('部分退款', 'Partial refund') : stateNames[statuses.indexOf(row.status)] || row.status || '—'}
    </span>;
  }
  const amountLabel = tr('实收', 'Gross');
  const refunds = tr('退款', 'Refunds');
  const disputes = tr('拒付', 'Disputes');
  const net = tr('净额', 'Net');
  const statusLabel = tr('状态', 'Status');
  const refLabel = tr('订单号', 'Order ID');
  const unverified = tr('币种待核实', 'Unverified currency');
  const utc = tr('创建时间 (UTC)', 'Created (UTC)');
  const columns = [
    { Header: coins ? tr('流水号', 'Entry ID') : refLabel, Cell: ({ row }) => orders
      ? <button className="txn-open" onClick={() => setDetail(row)}>{orderId(row)}</button>
      : <span className="ops-user-id">{orderId(row)}</span> },
    ...(!coins && !accountOnly ? [{ Header: t.user.user, Cell: ({ row }) => account(row) }] : []),
    { Header: coins ? t.user.type : t.user.plan, Cell: ({ row }) => coins
      ? eventNames[row.type - 1] || tr('其他', 'Other') : productLabel(row.productType || row.planType) },
    ...(coins ? [{ Header: t.user.coins, Cell: ({ row }) =>
      <strong className={row.coin >= 0 ? 'txn-credit' : ''}>{row.coin > 0 ? '+' : ''}{row.coin}</strong> }] : [
      { Header: statusLabel, Cell: ({ row }) => badge(row) },
    ]),
    ...(orders ? [
      { Header: amountLabel, Cell: ({ row }) => row.settled && !row.recognized ? unverified : price(row, 'grossMinor') },
      { Header: net, Cell: ({ row }) => <strong>{price(row, 'netMinor')}</strong> },
    ] : coins ? [] : [
      { Header: tr('到账金币 / VIP 到期 (UTC)', 'Coins / VIP expiry (UTC)'), Cell: ({ row }) =>
        row.planType === 'vip' ? date(row.planExpiry) : Number(row.coin || 0) + Number(row.bonusCoin || 0) },
    ]),
    { Header: utc, Cell: ({ row }) => date(row.createdAt) },
  ];
  const facts = (label, value) => <div><dt>{label}</dt><dd>{value || '—'}</dd></div>;
  const clear = () => update({ status: '', productType: '', startDate: '', endDate: '', reference: '' });

  return (
    <Layout t={t} lang={lang} setLang={setLang}>
      <div className="ops-heading">
        <h1>{accountOnly ? tr('用户交易记录', 'Account activity') : title}</h1>
        {accountOnly ? <button className="back-btn" onClick={() => window.history.length > 1 ? router.back() : router.replace('/user')}>
          <TablerIcon name="chevron-left" size={18} />{t.common.back}
        </button> : <Link href="/dashboard">{t.sidebar.dashboard}</Link>}
      </div>
      {!mounted ? null : missingUser ? <div className="ops-table-state">
        {tr('请先选择账号', 'Select an account first')}<Link className="reward-action" href="/user">{t.user.userTable}</Link>
      </div> : router.isReady && <>
        {scoped && <p className="txn-scope">
          <Link href={{ pathname: '/viewProfile', query: { userId } }}>{t.user.profile} · {userId}</Link>
        </p>}
        <MultiButton value={kind} options={options} labels={[title, paymentsTitle, coinTitle]}
          label={tr('查询类型', 'Activity')} setValue={(next) => update({
            kind: next, reference: '', status: '', productType: next === 'coins' ? '' : productType,
          })} />
        <form className="txn-filters" onSubmit={search} key={router.asPath}>
          <label>{tr('开始日期', 'From')} (UTC)<input type="date" name="startDate" defaultValue={startDate} /></label>
          <label>{tr('结束日期', 'To')} (UTC)<input type="date" name="endDate" defaultValue={endDate} /></label>
          {!coins && !coinOnly && <label>{t.user.plan}
            <select name="productType" defaultValue={productType}>
              <option value="">{tr('全部套餐', 'All plans')}</option>
              <option value="coin">{t.plan.coinPlan}</option>
              <option value="vip">{t.plan.vipPlan}</option>
            </select>
          </label>}
          {orders && <>
            <label>{statusLabel}
              <select name="status" defaultValue={status}>
                <option value="">{tr('全部状态', 'All statuses')}</option>
                {statuses.map((s, i) => <option key={s} value={s}>{stateNames[i]}</option>)}
              </select>
            </label>
            <label className="txn-reference">{refLabel}
              <input name="reference" type="search" defaultValue={reference} maxLength={160}
                placeholder={tr('订单号或支付 ID', 'Order or payment ID')} />
            </label>
          </>}
          <div>
            <button type="submit" className="ops-primary">{tr('查询', 'Apply')}</button>
            <button type="button" onClick={(e) => {
              for (const field of e.currentTarget.form.elements) if (field.name) field.value = '';
              clear();
            }}>{tr('重置', 'Reset')}</button>
          </div>
          {invalid && <p role="alert">{tr('请同时填写起止日期，结束日期不能早于开始日期，最多选 92 天。', 'Select both dates in order, up to 92 days.')}</p>}
        </form>
        {orders && !data && !failed && <div className="txn-placeholder" role="status">
          <span>{tr('汇总订单中…', 'Loading totals…')}</span>
          <div aria-hidden="true" />
        </div>}
        {orders && data && <>
          <div className="txn-summaries">
            {data.totals.map((row) => <section key={row.currencyCode}>
              <div>
                <h2>{row.currencyCode} · {net}</h2>
                <span>{row.count} {tr('笔', 'orders')}</span>
              </div>
              <strong>{currency(row, 'netMinor')}</strong>
              <dl>
                {facts(amountLabel, currency(row, 'grossMinor'))}
                {facts(refunds, currency(row, 'refundedMinor'))}
                {facts(disputes, currency(row, 'disputedMinor'))}
              </dl>
            </section>)}
          </div>
          <p className="txn-note">
            {tr('按订单创建时间统计筛选范围内的已支付和已退款订单。净额为实收扣除退款与拒付。', 'Totals include paid and refunded orders by creation time. Net excludes refunds and disputes.')}
            {data.unverified > 0 && <strong>{tr('另有 {n} 笔币种待核实，未计入汇总。', '{n} unverified orders excluded.').replace('{n}', data.unverified)}</strong>}
          </p>
        </>}
        {kind === 'payments' && <p className="txn-note">
          {tr('仅展示历史发放记录，退款后的净额与订单状态请查看订单记录。', 'Historical grants only. See Orders for current status and net amounts.')}
        </p>}
        <div className="user-table txn-list" hidden={orders && !data && !failed}>
          <div className="user-table-top">
            <h2>{orders ? tr('订单明细', 'Order details') : coins ? coinTitle : paymentsTitle}
              {data && <span> · {data.total}</span>}</h2>
            {data && <button type="button" onClick={retry}>{tr('刷新', 'Refresh')}</button>}
          </div>
          <Table lang={lang} columns={columns} rows={data?.rows} loading={!data && !failed}
            error={failed && tr('读取失败，请检查筛选条件或重试。', 'Could not load data. Check the filters or retry.')}
            onRetry={retry} emptyText={tr('当前范围内没有记录', 'No records in this range')} />
          {data && <Pagination total={data.total} rowsPerPage={size} activePage={page} lang={lang}
            onPageChange={(n) => update({ page: n })} onRowsPerPageChange={(n) => update({ size: n })} />}
        </div>
        <Modal open={!!detail} title={tr('订单详情', 'Order details')} onClose={() => setDetail(null)}>
          {detail && <div className="txn-detail">
            <dl className="ops-facts">
              {facts(refLabel, detail.uniqueId || detail._id)}
              {facts(tr('支付 ID', 'Payment ID'), detail.paymentIntentId)}
              {facts(t.user.user, account(detail))}
              {facts(statusLabel, badge(detail))}
              {facts(t.user.plan, productLabel(detail.productType))}
              {facts(t.user.paymentGateway, detail.paymentGateway)}
              {facts(utc, date(detail.createdAt))}
              {facts(tr('支付时间 (UTC)', 'Paid (UTC)'), date(detail.succeededAt))}
              {facts(amountLabel, price(detail, 'grossMinor'))}
              {facts(refunds, price(detail, 'refundedMinor'))}
              {facts(disputes, price(detail, 'disputedMinor'))}
              {facts(net, price(detail, 'netMinor'))}
            </dl>
            {!detail.recognized && <p className="txn-note">{detail.settled ? unverified : tr('未计入收入', 'Not counted as revenue')}</p>}
            <button className="reward-action" type="button" onClick={() => setDetail(null)}>{t.common.close}</button>
          </div>}
        </Modal>
      </>}
    </Layout>
  );
}
