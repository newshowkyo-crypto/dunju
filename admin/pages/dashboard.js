import { useEffect, useState } from 'react';
import Link from 'next/link';
import Layout from '../components/Layout';
import DateRangePicker from '../components/DateRangePicker';
import { api } from '../lib/api';
import { i18n, uiText, uiCopy, operatorLocale } from '../lib/i18n';
import useLang from '../lib/useLang';
import { Chart as ChartJS, CategoryScale, LinearScale, PointElement, LineElement, Tooltip, Filler } from 'chart.js';
import { Line } from 'react-chartjs-2';

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, Tooltip, Filler);

const labels = {
  zh: {
    title: '经营概览', users: '注册用户', series: '影片', episodes: '剧集', categories: '全部分类',
    orders: '已核实订单', net: '净实收', gross: '订单实收', refunds: '退款', disputes: '拒付',
    finance: '收入明细', currency: '币种', trend: '每日趋势', detail: '查看每日数据',
    empty: '该时段暂无记录', noSales: '该时段暂无已核实订单', review: '笔订单的币种待核实，未计入收入',
    retry: '重试', failed: '数据加载失败，请检查网络及访问权限。', loading: '正在读取经营数据…',
    policy: '按订单创建日（UTC）归集。净实收已扣除成功退款及处理中、已败诉的拒付。',
    filter: '切换趋势指标', recorded: '仅显示有记录的日期', refresh: '刷新数据',
  },
  en: {
    title: 'Overview', users: 'Registrations', series: 'Series', episodes: 'Episodes', categories: 'All categories',
    orders: 'Verified orders', net: 'Net revenue', gross: 'Gross receipts', refunds: 'Refunds', disputes: 'Disputes',
    finance: 'Revenue breakdown', currency: 'Currency', trend: 'Daily trends', detail: 'Daily figures',
    empty: 'No records for this period', noSales: 'No verified orders in this period', review: 'orders excluded due to unverified currency',
    retry: 'Retry', failed: 'Unable to load data. Check access and connection.', loading: 'Loading data…',
    policy: 'Grouped by order creation day (UTC). Net revenue excludes successful refunds and open or lost disputes.',
    filter: 'Trend metric', recorded: 'Only dates with records are shown', refresh: 'Refresh',
  },
};

function Trend({ rows, name, c, format }) {
  if (!rows.length) return <div className="metric-empty"><i className="bi bi-graph-up" />{c.empty}</div>;
  const data = {
    labels: rows.map(([day]) => day),
    datasets: [{
      label: name, data: rows.map(([, value]) => value),
      borderColor: '#6050c8', backgroundColor: '#6050c815', borderWidth: 2.5,
      pointRadius: rows.length < 25 ? 3 : 0, pointHoverRadius: 5, fill: true,
    }],
  };
  const options = {
    responsive: true, maintainAspectRatio: false, animation: false,
    interaction: { intersect: false, mode: 'index' },
    plugins: { tooltip: { callbacks: { label: (ctx) => name + '  ' + format(ctx.parsed.y) } } },
    scales: {
      x: { grid: { display: false }, ticks: {
        maxTicksLimit: (ctx) => ctx.chart.width < 420 ? 3 : 5,
        maxRotation: 0, autoSkipPadding: 14,
        callback(value) {
          const day = this.getLabelForValue(value);
          return this.chart.width < 420 ? day.slice(5) : day;
        },
      } },
      y: { beginAtZero: true, ticks: { maxTicksLimit: 6, precision: 0, callback: format }, grid: { color: '#ebecf3' } },
    },
  };
  return <>
    <div className="metric-plot"><Line data={data} options={options} aria-label={name} /></div>
    <details>
      <summary>{c.detail}</summary>
      <dl>{rows.map(([day, value]) => <div key={day}><dt>{day}</dt><dd>{format(value)}</dd></div>)}</dl>
    </details>
  </>;
}

const activities = [
  ['landing', '访问会话', 'Visits'],
  ['retention', '回访会话', 'Return visits'],
  ['detail', '查看详情', 'Detail views'],
  ['play', '开始播放', 'Plays started'],
  ['paywall', '解锁弹窗', 'Unlock prompts'],
  ['unlock', '新解锁', 'New unlocks'],
  ['order', '发起订单', 'Orders started'],
];

function AudienceActivity({ startDate, endDate, retry, lang, locale, c }) {
  const [counts, setCounts] = useState(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setFailed(false);
    setCounts(null);
    const query = new URLSearchParams({ startDate, endDate });
    api.get('/api/admin/dashboard/activitySummary?' + query).then((result) => {
      if (!result.status || !activities.every(([key]) => Number.isSafeInteger(result.data?.[key]) &&
        result.data[key] >= 0)) throw new Error();
      if (active) setCounts(result.data);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [startDate, endDate, retry, attempt]);

  const peak = counts && Math.max(...activities.map(([key]) => counts[key]));
  return (
    <section className="audience" aria-labelledby="audience-title">
      <header>
        <h2 id="audience-title">{uiText(lang, '观看与购买行为', 'Viewing and purchase activity')}</h2>
        <span>{uiText(lang, '按事件次数统计', 'Event counts')} · UTC</span>
      </header>
      {failed ? <div className="ops-feedback" role="alert">
        {c.failed}<button onClick={() => setAttempt((v) => v + 1)}>{c.retry}</button>
      </div> : !counts ? <div className="ops-feedback" role="status">{c.loading}</div>
        : !peak ? <div className="audience-empty">
          <i className="bi bi-bar-chart-line" aria-hidden="true" />
          <strong>{uiText(lang, '该时段暂无行为记录', 'No activity recorded for this period')}</strong>
          <span>{uiText(lang, '可调整上方日期，或检查站点的分析授权设置。', 'Try another date range or check site analytics consent.')}</span>
        </div> : <>
          <dl>{activities.map(([key, cn, en]) => (
            <div key={key} data-event={key}>
              <dt>{uiText(lang, cn, en)}</dt>
              <dd>
                <span aria-hidden="true"><i style={{ width: (counts[key] / peak * 100) + '%' }} /></span>
                <b>{counts[key].toLocaleString(locale)}</b>
              </dd>
            </div>
          ))}</dl>
          <details>
            <summary>{uiText(lang, '统计说明', 'How to read this chart')}</summary>
            <p>{uiText(lang, '回访指有历史访问标记的浏览器开启新会话，同一会话刷新不重复计算。播放统计剧集和推荐流实际开始播放的次数。新解锁仅在服务端确认首次解锁单集后上报。', 'Return visits are new sessions in a browser with a previous visit. Reloads do not count. Plays start when an episode or feed video actually plays. Unlocks require a new episode unlock confirmed by the server.')}</p>
          </details>
        </>}
      <p>{uiText(lang, '仅统计允许分析的浏览器上报，按接收日期汇总。一次访问可能产生多次播放。发起订单不代表付款成功，请以收入明细为准。', 'Counts include only permitted browser events by date received. One visit can include multiple plays. Check receipts for completed payments.')}</p>
    </section>
  );
}

function Operations({ lang, locale, retry }) {
  const [snapshot, setSnapshot] = useState(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setFailed(false);
    setSnapshot(null);
    api.get('/api/admin/dashboard/operations').then(({ status, data }) => {
      if (!status || !['reports', 'failed', 'titles'].every((key) => Number.isSafeInteger(data?.[key])) ||
        !['support', 'mail'].every((key) => typeof data[key] === 'boolean') ||
        !['off', 'webhook', 'live', 'test'].includes(data.checkout)) throw new Error();
      if (active) setSnapshot(data);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [retry, attempt]);

  const title = uiText(lang, '运营巡检', 'Site checks');
  if (failed) return <div className="ops-checks checks-message" role="alert">
    {uiText(lang, '无法读取巡检结果', 'Site checks unavailable')}
    <button onClick={() => setAttempt((v) => v + 1)}>{uiText(lang, '重试', 'Retry')}</button>
  </div>;
  if (!snapshot) return <div className="ops-checks checks-message" role="status">{title}…</div>;

  const { reports, failed: jobs, titles, support, mail, checkout } = snapshot;
  const payment = {
    off: uiText(lang, '不可用', 'Unavailable'),
    webhook: uiText(lang, '缺少回调密钥', 'No webhook key'),
    test: uiText(lang, '测试模式', 'Test mode'),
    live: uiText(lang, '正式配置', 'Live settings'),
  };
  const configured = (ok) => ok ? (uiText(lang, '已配置', 'Configured')) : (uiText(lang, '未配置', 'Missing'));
  const rows = [
    ['flag', uiText(lang, '待分派举报', 'Open reports'), reports.toLocaleString(locale), reports > 0, '/reports?status=open'],
    ['film', uiText(lang, '转码失败', 'Failed transcodes'), jobs.toLocaleString(locale), jobs > 0, '/episodeList?transcode=failed'],
    ['collection-play', uiText(lang, '公开影片', 'Public titles'), titles.toLocaleString(locale), !titles, '/filmList'],
    ['credit-card', uiText(lang, '网页支付', 'Web checkout'), payment[checkout], checkout !== 'live', '/setting?tab=paymentSetting'],
    ['headset', uiText(lang, '客服邮箱', 'Support address'), configured(support), !support, '/setting?tab=generalSetting'],
    ['envelope', uiText(lang, '发信通道', 'Outgoing mail'), configured(mail), !mail, '/credentials?group=smtp'],
  ];
  const count = rows.filter((row) => row[3]).length;
  return <details className="ops-checks">
    <summary>
      <i className="bi bi-clipboard-check" aria-hidden="true" />
      <strong>{title}</strong>
      <span>{uiText(lang, '全站当前状态', 'Current site status')}</span>
      <b data-attention={count > 0}>{uiText(lang, '{n} 项待核对', '{n} to review').replace('{n}', count)}</b>
      <i className="bi bi-chevron-down" aria-hidden="true" />
    </summary>
    <div>
      {rows.map(([icon, label, value, attention, href]) => (
        <Link key={icon} href={href} data-attention={attention}>
          <i className={'bi bi-' + icon} aria-hidden="true" />
          <span>{label}</span>
          <strong>{value}</strong>
          <i className="bi bi-chevron-right" aria-hidden="true" />
        </Link>
      ))}
    </div>
    <p>{uiText(lang, '不受日期筛选影响。公开影片仅统计已发布且不限地区的片目。支付和邮件只检查配置，收款及送达需单独验证。', 'Independent of selected dates. Public titles exclude regional restrictions. Verify payments and email delivery separately.')}</p>
  </details>;
}

export default function Dashboard() {
  const [lang, setLang] = useLang('zh');
  const t = i18n[lang];
  const c = uiCopy(lang, labels);
  const [startDate, setStartDate] = useState('All');
  const [endDate, setEndDate] = useState('All');
  const [data, setData] = useState(null);
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState('');
  const [metric, setMetric] = useState('net');
  const refresh = () => setRetry((v) => v + 1);
  useEffect(() => {
    let active = true;
    const query = new URLSearchParams({ startDate, endDate });
    const base = '/api/admin/dashboard/';
    setData(null);
    setFailed(false);
    Promise.all([
      api.get(base + 'dashboardCount?' + query),
      api.get(base + 'chartAnalytic?type=User&' + query),
    ]).then(([counts, registrations]) => {
      if (!counts.status || !registrations.status) throw new Error();
      if (active) setData({ ...counts.data, users: registrations.chartAnalyticOfUsers });
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [startDate, endDate, retry]);

  const currencies = data?.recognizedCurrencies || [];
  const currency = currencies.includes(selected) ? selected : currencies[0];
  const sales = data?.netRevenueByCurrency?.[currency];
  const scale = sales?.scale;
  const showRevenue = metric === 'net' && !!sales;
  const locale = operatorLocale(lang);
  const amount = (n) => (n / 10 ** scale).toLocaleString(locale, {
    minimumFractionDigits: scale, maximumFractionDigits: scale,
  });
  const trend = showRevenue
    ? Object.entries(sales.dailyNetMinor || {}).sort(([a], [b]) => a.localeCompare(b))
    : (data?.users || []).map((row) => [row._id, row.count]);
  const cards = [
    ['users', 'totalUsers', 'people', '/user'],
    ['series', 'totalMovieSeries', 'collection-play', '/filmList'],
    ['episodes', 'totalShortVideos', 'film', '/episodeList'],
    ['categories', 'totalCategory', 'grid', '/filmCategory'],
  ];

  return (
    <Layout t={t} lang={lang} setLang={setLang}>
      <header className="ops-heading">
        <h1>{c.title}</h1>
        <div className="metric-toolbar">
          <span>UTC</span>
          <DateRangePicker {...{ startDate, endDate, setStartDate, setEndDate, t }} utc />
          <button className="ops-period" aria-label={c.refresh} onClick={refresh} disabled={!data && !failed}>
            <i className="bi bi-arrow-clockwise" />
          </button>
        </div>
      </header>
      <Operations {...{ lang, locale, retry }} />
      {failed ? <div className="ops-feedback" role="alert">{c.failed}<button onClick={refresh}>{c.retry}</button></div>
        : !data ? <div className="ops-feedback" role="status">{c.loading}</div> : <>
          <div className="metric-cards">
            {cards.map(([key, prop, icon, href]) => <Link href={href} key={key}>
              <span><i className={'bi bi-' + icon} />{c[key]}</span>
              <strong>{data[prop].toLocaleString(locale)}</strong>
              <i className="bi bi-arrow-up-right" aria-hidden="true" />
            </Link>)}
          </div>
          <div className="metric-grid">
            <section className="metric-money">
              <header>
                <h2>{c.finance}</h2>
                {sales && <select aria-label={c.currency} value={currency} onChange={(e) => setSelected(e.target.value)}>
                  {currencies.map((code) => <option key={code}>{code}</option>)}
                </select>}
              </header>
              {sales ? <>
                <span>{c.net} · {currency}</span>
                <strong className="metric-net">{amount(sales.netMinor)}</strong>
                <dl>
                  <div><dt>{c.orders}</dt><dd>{sales.orderCount.toLocaleString(locale)}</dd></div>
                  <div><dt>{c.gross}</dt><dd>{amount(sales.orderGrossMinor)}</dd></div>
                  <div><dt>{c.refunds}</dt><dd>{amount(sales.refundedMinor)}</dd></div>
                  <div><dt>{c.disputes}</dt><dd>{amount(sales.disputedMinor)}</dd></div>
                </dl>
              </> : <div className="metric-empty"><i className="bi bi-receipt" />{c.noSales}</div>}
              {data.unverifiedOrders > 0 && <p className="metric-review">{data.unverifiedOrders} {c.review}</p>}
              <Link href="/orderHistory">{t.sidebar.orderHistory} <i className="bi bi-arrow-right" /></Link>
            </section>
            <section className="metric-trend">
              <header>
                <h2>{c.trend}</h2>
                <div role="group" aria-label={c.filter}>
                  {['net', 'users'].map((key) => <button key={key} disabled={key === 'net' && !sales}
                    aria-pressed={key === (showRevenue ? 'net' : 'users')} onClick={() => setMetric(key)}>
                    {c[key]}{key === 'net' && currency ? ' · ' + currency : ''}
                  </button>)}
                </div>
              </header>
              <p>{c.recorded}</p>
              <Trend c={c} rows={trend} name={showRevenue ? c.net + ' · ' + currency : c.users}
                format={showRevenue ? amount : (n) => n.toLocaleString(locale)} />
            </section>
          </div>
          <p className="metric-policy"><i className="bi bi-info-circle" /> {c.policy}</p>
          <AudienceActivity {...{ startDate, endDate, retry, lang, locale, c }} />
        </>}
    </Layout>
  );
}
