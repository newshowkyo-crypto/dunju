import { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import Layout from '../components/Layout';
import Table from '../components/Table';
import Pagination from '../components/Pagination';
import Button from '../components/Button';
import MultiButton from '../components/MultiButton';
import DateRangePicker from '../components/DateRangePicker';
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

const TAB_KEYS = ['coinPlan', 'vipPlan'];

// 金币套餐购买记录 tab
function CoinPlanTab({ t, lang }) {
  const router = useRouter();
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [earnings, setEarnings] = useState(0);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [startDate, setStartDate] = useState('All');
  const [endDate, setEndDate] = useState('All');

  const load = () => {
    api
      .get(
        `/api/admin/coinPlan/fetchCoinplanHistory?start=${page}&limit=${size}&startDate=${startDate}&endDate=${endDate}`
      )
      .then((res) => {
        if (res.status) {
          setRows(res.history || []);
          setTotal(res.totalHistory || 0);
          setEarnings(res.totalAdminEarnings ?? 0);
        }
      })
      .catch((err) => toast.error(err.message));
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, size, startDate, endDate]);

  const columns = [
    {
      Header: t.common.no,
      body: 'no',
      Cell: ({ index }) => (
        <span className="  text-nowrap">{(page - 1) * size + parseInt(index) + 1}</span>
      ),
    },
    {
      Header: t.plan.name,
      body: 'name',
      Cell: ({ row }) => <span className="  text-nowrap">{row.name || '-'}</span>,
    },
    {
      Header: t.plan.totalPurchases,
      body: 'totalPurchases',
      Cell: ({ row }) => <span className="  text-nowrap">{row.totalPurchases ?? '-'}</span>,
    },
    {
      Header: t.plan.amountSpent,
      body: 'amountSpent',
      Cell: ({ row }) => <span className="  text-nowrap">{row.amountSpent ?? '-'}</span>,
    },
    {
      Header: t.common.date,
      body: 'createdAt',
      Cell: ({ row }) => <span className="  text-nowrap">{fmtDate(row.createdAt)}</span>,
    },
    {
      Header: t.plan.history,
      body: 'action',
      Cell: ({ row }) => (
        <div className="action-button">
          {/* [推测] 原版该列按钮样式未采集到，用 themeBtn 文本按钮 */}
          <Button
            btnName={t.plan.history}
            onClick={() => router.push('/coinPlanHistory?userId=' + row._id)}
          />
        </div>
      ),
    },
  ];

  return (
    <div className="user-table real-user mb-3">
      <div className="align-items-center d-flex justify-content-between user-table-top">
        <h5
          style={{
            fontWeight: '500',
            fontSize: '20px',
            marginBottom: '5px',
            marginTop: '5px',
          }}
        >
          {t.plan.coinPlanHistory}
        </h5>
        <p className="fw-medium m-0 text-success">
          {t.plan.adminEarnings.replace('{amount}', earnings)}
        </p>
      </div>
      {/* [推测] 原版 SSR 未出现日期筛选，此处按 API 合约补上 */}
      <div className="d-flex justify-content-end px-3 pt-3">
        <DateRangePicker
          startDate={startDate}
          endDate={endDate}
          setStartDate={setStartDate}
          setEndDate={setEndDate}
          t={t}
        />
      </div>
      <Table columns={columns} rows={rows} rowKey="_id" colSpan={25} emptyText={t.common.noDataFound} />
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
  );
}

// VIP 套餐购买记录 tab
function VipPlanTab({ t, lang }) {
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [earnings, setEarnings] = useState(0);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [startDate, setStartDate] = useState('All');
  const [endDate, setEndDate] = useState('All');

  const load = () => {
    api
      .get(
        `/api/admin/vipPlan/fetchVipPlanHistory?start=${page}&limit=${size}&startDate=${startDate}&endDate=${endDate}`
      )
      .then((res) => {
        if (res.status) {
          setRows(res.history || []);
          setTotal(res.totalHistory || 0);
          setEarnings(res.totalAdminEarnings ?? 0);
        }
      })
      .catch((err) => toast.error(err.message));
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, size, startDate, endDate]);

  const columns = [
    {
      Header: t.common.no,
      body: 'no',
      Cell: ({ index }) => (
        <span className="  text-nowrap">{(page - 1) * size + parseInt(index) + 1}</span>
      ),
    },
    {
      Header: t.plan.uniqueId,
      body: 'uniqueId',
      Cell: ({ row }) => <span className="  text-nowrap">{row.uniqueId || '-'}</span>,
    },
    {
      Header: t.plan.username,
      body: 'username',
      Cell: ({ row }) => <span className="  text-nowrap">{row.username || '-'}</span>,
    },
    {
      Header: t.plan.paymentGateway,
      body: 'paymentGateway',
      Cell: ({ row }) => <span className="  text-nowrap">{row.paymentGateway || '-'}</span>,
    },
    {
      Header: t.plan.price,
      body: 'price',
      Cell: ({ row }) => <span className="  text-nowrap">{row.price ?? '-'}</span>,
    },
    {
      Header: t.plan.offerPrice,
      body: 'offerPrice',
      Cell: ({ row }) => <span className="  text-nowrap">{row.offerPrice ?? '-'}</span>,
    },
    {
      Header: t.plan.validity,
      body: 'validity',
      Cell: ({ row }) => <span className="  text-nowrap">{row.validity ?? '-'}</span>,
    },
    {
      Header: t.plan.validityType,
      body: 'validityType',
      Cell: ({ row }) => <span className="  text-nowrap">{row.validityType || '-'}</span>,
    },
    {
      Header: t.common.date,
      body: 'date',
      Cell: ({ row }) => <span className="  text-nowrap">{fmtDate(row.date)}</span>,
    },
  ];

  return (
    <div className="user-table real-user mb-3">
      <div className="align-items-center d-flex justify-content-between user-table-top">
        <h5
          style={{
            fontWeight: '500',
            fontSize: '20px',
            marginBottom: '5px',
            marginTop: '5px',
          }}
        >
          {t.plan.vipPlanHistory}
        </h5>
        <p className="fw-medium m-0 text-success">
          {t.plan.adminEarnings.replace('{amount}', earnings)}
        </p>
      </div>
      {/* [推测] 原版 SSR 未出现日期筛选，此处按 API 合约补上 */}
      <div className="d-flex justify-content-end px-3 pt-3">
        <DateRangePicker
          startDate={startDate}
          endDate={endDate}
          setStartDate={setStartDate}
          setEndDate={setEndDate}
          t={t}
        />
      </div>
      <Table columns={columns} rows={rows} rowKey="_id" colSpan={25} emptyText={t.common.noDataFound} />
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
  );
}

export default function OrderHistory() {
  const [lang, setLang] = useLang('zh');
  const t = i18n[lang];
  const [tabKey, setTabKey] = useState('coinPlan');
  const labels = [t.plan.coinPlan, t.plan.vipPlan];

  return (
    <Layout t={t} lang={lang} setLang={setLang}>
      <div className="userPage" style={{ height: '80vh' }}>
        <MultiButton
          value={labels[TAB_KEYS.indexOf(tabKey)] || labels[0]}
          setValue={(label) => {
            const idx = labels.indexOf(label);
            if (idx >= 0) setTabKey(TAB_KEYS[idx]);
          }}
          labels={labels}
          storageKey="orderHistoryTab"
        />
        {tabKey === 'coinPlan' && <CoinPlanTab t={t} lang={lang} />}
        {tabKey === 'vipPlan' && <VipPlanTab t={t} lang={lang} />}
      </div>
    </Layout>
  );
}
