import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import Layout from '../components/Layout';
import TablerIcon from '../components/TablerIcon';
import { api } from '../lib/api';
import { i18n } from '../lib/i18n';
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Tooltip,
  Filler,
} from 'chart.js';
import { Line } from 'react-chartjs-2';

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, Tooltip, Filler);

const fmt = (d) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

// 与原版 DateRangePicker 的预设区间一致
const RANGES = [
  { key: 'All', label: 'All', start: 'All', end: 'All' },
  { key: 'Today', label: 'Today', start: () => fmt(new Date()), end: () => fmt(new Date()) },
  {
    key: 'Yesterday',
    label: 'Yesterday',
    start: () => fmt(new Date(Date.now() - 86400000)),
    end: () => fmt(new Date(Date.now() - 86400000)),
  },
  {
    key: 'Last 7 Days',
    label: 'Last 7 Days',
    start: () => fmt(new Date(Date.now() - 6 * 86400000)),
    end: () => fmt(new Date()),
  },
  {
    key: 'Last 30 Days',
    label: 'Last 30 Days',
    start: () => fmt(new Date(Date.now() - 29 * 86400000)),
    end: () => fmt(new Date()),
  },
  {
    key: 'This Month',
    label: 'This Month',
    start: () => fmt(new Date(new Date().getFullYear(), new Date().getMonth(), 1)),
    end: () => fmt(new Date()),
  },
  {
    key: 'Last Month',
    label: 'Last Month',
    start: () => fmt(new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1)),
    end: () => fmt(new Date(new Date().getFullYear(), new Date().getMonth(), 0)),
  },
];

function DateRangePicker({ startDate, endDate, setStartDate, setEndDate, t }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const [customStart, setCustomStart] = useState(startDate === 'All' ? '' : startDate);
  const [customEnd, setCustomEnd] = useState(endDate === 'All' ? '' : endDate);

  useEffect(() => {
    const onDoc = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  const pick = (r) => {
    const s = typeof r.start === 'function' ? r.start() : r.start;
    const e = typeof r.end === 'function' ? r.end() : r.end;
    setStartDate(s);
    setEndDate(e);
    setOpen(false);
  };

  const applyCustom = () => {
    if (customStart && customEnd) {
      setStartDate(customStart);
      setEndDate(customEnd);
      setOpen(false);
    }
  };

  const label =
    startDate === 'All' && endDate === 'All'
      ? t.common.allRange || 'All'
      : `${startDate} ~ ${endDate}`;

  return (
    <div className="date-range-box" ref={ref} style={{ position: 'relative' }}>
      <input
        type="text"
        readOnly
        placeholder="选择日期范围"
        className="daterange float-right  mr-4  text-center undefined undefined"
        style={{
          fontWeight: 500,
          cursor: 'pointer',
          background: 'white',
          color: 'rgba(0, 0, 0, 0.87)',
          display: 'flex',
          width: '100%',
          justifyContent: 'end',
          fontSize: 13,
          padding: 7,
          maxWidth: 250,
          borderRadius: 5,
          border: '1px solid #e83a57',
        }}
        value={label}
        onClick={() => setOpen((v) => !v)}
      />
      {open && (
        <div className="date-range-panel">
          {RANGES.map((r) => (
            <div
              key={r.key}
              className={`date-range-item${
                startDate === r.start && endDate === r.end ? ' active' : ''
              }`}
              onClick={() => pick(r)}
            >
              {r.label}
            </div>
          ))}
          <div className="date-range-custom">
            <input type="date" value={customStart} onChange={(e) => setCustomStart(e.target.value)} />
            <span>~</span>
            <input type="date" value={customEnd} onChange={(e) => setCustomEnd(e.target.value)} />
            <button type="button" className="themeBtn py-1 px-2" onClick={applyCustom}>
              OK
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function Dashboard() {
  const router = useRouter();
  const [lang, setLang] = useState('zh');
  const t = i18n[lang];
  const [stats, setStats] = useState(null);
  const [users, setUsers] = useState([]);
  const [revenue, setRevenue] = useState([]);
  const [startDate, setStartDate] = useState('All');
  const [endDate, setEndDate] = useState('All');
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const saved = localStorage.getItem('admin_lang');
    if (saved) setLang(saved);
  }, []);

  useEffect(() => {
    if (!startDate || !endDate) return;
    setLoaded(false);
    api
      .get(`/api/admin/dashboard/dashboardCount?startDate=${startDate}&endDate=${endDate}`)
      .then((res) => {
        if (res.status) setStats(res.data);
      });
    api
      .get(
        `/api/admin/dashboard/chartAnalytic?startDate=${startDate}&endDate=${endDate}&type=User`
      )
      .then((res) => {
        if (res.status) setUsers(res.chartAnalyticOfUsers || []);
      });
    api
      .get(
        `/api/admin/dashboard/chartAnalytic?startDate=${startDate}&endDate=${endDate}&type=revenue`
      )
      .then((res) => {
        if (res.status) setRevenue(res.chartAnalyticOfRevenue || []);
      })
      .finally(() => setLoaded(true));
  }, [startDate, endDate]);

  const handleSetLang = (l) => {
    setLang(l);
    localStorage.setItem('admin_lang', l);
  };

  const cards = useMemo(() => {
    if (!stats) return [];
    return [
      { title: t.dashboard.totalUser, count: stats.totalUsers, icon: 'users', href: '/user' },
      {
        title: t.dashboard.totalFilmCategory,
        count: stats.totalCategory,
        icon: 'movie',
        href: '/filmCategory',
      },
      {
        title: t.dashboard.totalShortVideo,
        count: stats.totalShortVideos,
        icon: 'clipboard-data',
        href: '/filmList',
      },
      {
        title: t.dashboard.totalMovieSeries,
        count: stats.totalMovieSeries,
        icon: 'video',
        href: '/episodeList',
      },
      {
        title: t.dashboard.totalRevenue,
        count: stats.totalRevenue,
        icon: 'history',
        href: '/orderHistory',
      },
    ];
  }, [stats, t]);

  const chartData = useMemo(() => {
    const labels = Array.from(
      new Set([
        ...users.map((u) => u._id),
        ...revenue.map((r) => r._id),
      ])
    ).sort();
    const userMap = Object.fromEntries(users.map((u) => [u._id, u.count]));
    const revenueMap = Object.fromEntries(revenue.map((r) => [r._id, r.count]));
    return {
      labels,
      datasets: [
        {
          name: 'Total User',
          data: labels.map((l) => userMap[l] || 0),
        },
        {
          name: 'Total Revenue',
          data: labels.map((l) => revenueMap[l] || 0),
        },
      ],
    };
  }, [users, revenue]);

  return (
    <Layout t={t} lang={lang} setLang={handleSetLang}>
      <div className="dashboard " style={{ padding: 15, marginTop: 0 }}>
        <div className="dashboardHeader primeHeader !mb-0 !p-0">
          <h4 className="heading-dashboard fw-semibold d-block">{t.dashboard.welcomeAdmin}</h4>
          <div>
            <div className="row align-items-center" style={{ color: 'white' }}>
              <div className="text-black  col-12 col-sm-12 col-md-12 col-lg-6">
                <div className="boxBetween ">
                  <div className="title">
                    <h4
                      className="mb-0  text-capitalize text-nowrap"
                      style={{ fontSize: 20, fontWeight: 500 }}
                    >
                      {t.dashboard.title}
                    </h4>
                  </div>
                </div>
              </div>
              <div
                className="col-12 col-sm-12 col-md-12 col-lg-4 pl-0 col-lg-6"
                style={{ paddingRight: 10, paddingLeft: 0 }}
              >
                <div className="dayAnalytics">
                  <DateRangePicker
                    startDate={startDate}
                    endDate={endDate}
                    setStartDate={setStartDate}
                    setEndDate={setEndDate}
                    t={t}
                  />
                </div>
              </div>
              <div className="d-flex align-items-center justify-content-between mt-3"></div>
            </div>
          </div>
        </div>

        <div className="dashBoardMain px-4 mt-4">
          <div className="row dashboard-count-box mt-2">
            {cards.map((c, i) => (
              <div
                className="col-xl-4 col-sm-6 col-12 cursor-pointer"
                key={i}
                onClick={() => router.push(c.href)}
              >
                <div className="card">
                  <div className="card-content cursor-pointer">
                    <div className="card-body p-4">
                      <div className="align-content-center d-flex justify-content-between media">
                        <div className="media-body text-left">
                          <h3 className="warning">{c.count ?? 0}</h3>
                          <span className="fw-medium">{c.title}</span>
                        </div>
                        <div className="align-self-center">
                          <TablerIcon name={c.icon} className=" icon-color" />
                        </div>
                      </div>
                      <div className="progress mt-2 mb-0" style={{ height: 7 }}>
                        <div
                          className="progress-bar"
                          role="progressbar"
                          style={{ width: '50%' }}
                          aria-valuenow={50}
                          aria-valuemin={0}
                          aria-valuemax={100}
                        ></div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>

          <div className="dashboard-analytics">
            <h6 className="heading-dashboard">{t.dashboard.dataAnalytics}</h6>
            <div className="row dashboard-chart justify-content-between">
              <div
                className="col-lg-12 col-md-12 col-sm-12 mt-lg-0 mt-4 dashboard-chart-box"
                style={{ position: 'relative' }}
              >
                <div id="chart" className="dashboard-user-count" style={{ height: '100%' }}>
                  <div className="mt-3">
                    {loaded && chartData.labels.length > 0 ? (
                      <Line
                        data={{
                          labels: chartData.labels,
                          datasets: chartData.datasets.map((ds, idx) => ({
                            label: ds.name,
                            data: ds.data,
                            borderColor: idx === 0 ? '#e83a57' : '#786D81',
                            backgroundColor: (ctx) => {
                              const { chart } = ctx;
                              const { ctx: c, chartArea } = chart;
                              if (!chartArea) return 'rgba(232,58,87,0.15)';
                              const g = c.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
                              const base = idx === 0 ? '232,58,87' : '120,109,129';
                              g.addColorStop(0, `rgba(${base},0.45)`);
                              g.addColorStop(1, `rgba(${base},0.02)`);
                              return g;
                            },
                            fill: true,
                            tension: 0.35,
                            pointRadius: 0,
                            borderWidth: 2,
                          })),
                        }}
                        options={{
                          responsive: true,
                          maintainAspectRatio: false,
                          height: 380,
                          plugins: {
                            legend: { position: 'top', align: 'end', display: true },
                            tooltip: { mode: 'index', intersect: false },
                          },
                          scales: {
                            y: { beginAtZero: true, ticks: { precision: 0 } },
                            x: { grid: { display: false } },
                          },
                        }}
                      />
                    ) : (
                      <p className="text-muted text-center mb-0">{t.common.noDataFound}</p>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Layout>
  );
}
