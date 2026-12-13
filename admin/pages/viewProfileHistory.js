import { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import Layout from '../components/Layout';
import TablerIcon from '../components/TablerIcon';
import Table from '../components/Table';
import Pagination from '../components/Pagination';
import Button from '../components/Button';
import MultiButton from '../components/MultiButton';
import DateRangePicker from '../components/DateRangePicker';
import { api } from '../lib/api';
import { i18n } from '../lib/i18n';
import useLang from '../lib/useLang';
import { toast } from '../components/Toast';

const TABS = ['Coin History', 'Coin Plan History', 'VIP Plan History'];

// 原版 moment(row.date).format('DD/MM/YYYY')；复刻版无 moment，用原生 Date 等价实现
const fmtDate = (d) => {
  if (!d) return '-';
  const dt = new Date(d);
  if (Number.isNaN(dt.getTime())) return '-';
  return dt.toLocaleDateString('en-GB');
};

// 金币流水类型（原版数值 1-8）
const coinTypeLabel = (type, t) => {
  switch (type) {
    case 1:
      return t.user.dailyCheckInReward;
    case 2:
      return t.user.adViewReward;
    case 3:
      return t.user.loginReward;
    case 4:
      return t.user.referralReward;
    case 5:
      return t.user.coinPlanSubscription;
    case 6:
      return t.user.unlockVideo;
    case 7:
      return t.user.autoUnlockVideo;
    case 8:
      return t.user.videoViewCoinDeduct;
    default:
      return t.user.notAvailable;
  }
};

const coinTypeColor = (type) => {
  switch (type) {
    case 1:
      return '#008000';
    case 2:
      return '#D68C00';
    case 3:
      return '#FF8C00';
    case 4:
      return '#0056B3';
    case 5:
      return '#8a82fb';
    case 6:
      return '#D62828';
    case 7:
      return '#0277BD';
    case 8:
      return '#616161';
    default:
      return '#555555';
  }
};

// ───────────────────────── Coin History ─────────────────────────
function CoinHistory({ userId, startDate, endDate, t, lang }) {
  const [rows, setRows] = useState([]);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);

  useEffect(() => {
    setPage(1);
  }, [userId, startDate, endDate]);

  useEffect(() => {
    if (!userId) return;
    api
      .get(
        `/api/admin/history/retrieveUserCoinTransactions?startDate=${startDate}&endDate=${endDate}&userId=${userId}`
      )
      .then((res) => {
        if (res.status) setRows(res.data || []);
        else toast.error(res.message);
      })
      .catch((err) => toast.error(err.message));
  }, [userId, startDate, endDate]);

  // [推测] 原版该接口一次性返回全部记录，前端按页切片；复刻沿用此行为
  const total = rows.length;
  const pageRows = rows.slice((page - 1) * size, page * size);

  const columns = [
    {
      Header: t.common.no,
      // [推测] 原版此处为 page*index+1（有 bug），这里改用正确的 (page-1)*size+index+1
      Cell: ({ index }) => <span>{(page - 1) * size + index + 1}</span>,
    },
    {
      Header: t.user.uniqueId,
      Cell: ({ row }) => (
        <div className="userProfile">
          <span>{row.uniqueId}</span>
        </div>
      ),
    },
    {
      Header: t.user.coin,
      Cell: ({ row }) => (
        <div className="userProfile">
          <span style={{ color: row.type === 6 ? '#D62828' : 'black' }}>
            {row.type === 6 ? `-${row.coin}` : `${row.coin}`}
          </span>
        </div>
      ),
    },
    {
      Header: t.user.type,
      Cell: ({ row }) => (
        <button
          className="mx-auto btn fw-semibold"
          style={{
            color: coinTypeColor(row.type),
            borderRadius: '10px',
            padding: '8px 16px',
            border: 'none',
          }}
        >
          {coinTypeLabel(row.type, t)}
        </button>
      ),
    },
    {
      Header: t.common.date,
      Cell: ({ row }) => (
        <span className="text-capitalize cursorPointer">{fmtDate(row.date)}</span>
      ),
    },
  ];

  return (
    <div>
      <div className="user-table real-user mb-3">
        <div className="user-table-top">
          <h5
            style={{
              fontWeight: 500,
              fontSize: '20px',
              marginBottom: '5px',
              marginTop: '5px',
            }}
          >
            {t.user.coinHistoryTable}
          </h5>
        </div>
        <Table
          columns={columns}
          rows={pageRows}
          rowKey="_id"
          colSpan={16}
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
  );
}

// ───────────────────────── Coin Plan History ─────────────────────────
function CoinPlanHistory({ userId, startDate, endDate, t, lang }) {
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);

  useEffect(() => {
    setPage(1);
  }, [userId, startDate, endDate]);

  useEffect(() => {
    if (!userId) return;
    api
      .get(
        `/api/admin/coinPlan/fetchCoinplanHistory?start=${page}&limit=${size}&startDate=${startDate}&endDate=${endDate}&userId=${userId}`
      )
      .then((res) => {
        if (res.status) {
          const history = res.data?.history || [];
          const flat = history.flatMap((h) => h.coinPlanPurchase || []);
          setRows(flat);
          setTotal(res.data?.totalHistory || flat.length);
        } else {
          toast.error(res.message);
        }
      })
      .catch((err) => toast.error(err.message));
  }, [userId, startDate, endDate, page, size]);

  // [推测] 带 userId 时接口返回该用户全部购买记录（不分页），前端按页切片
  const pageRows = rows.slice((page - 1) * size, page * size);

  const columns = [
    {
      Header: t.common.no,
      Cell: ({ index }) => (
        <span className="  text-nowrap">{(page - 1) * size + index + 1}</span>
      ),
    },
    {
      Header: t.user.uniqueId,
      Cell: ({ row }) => <span className="  text-nowrap">{row.uniqueId || '-'}</span>,
    },
    {
      // [推测] 原版有此列，但复刻接口未返回 paymentGateway，实际显示 "-"
      Header: t.user.paymentGateway,
      Cell: ({ row }) => (
        <span className="  text-nowrap">{row.paymentGateway || '-'}</span>
      ),
    },
    {
      Header: t.user.coin,
      Cell: ({ row }) => <span className="  text-nowrap">{row.coin ?? '-'}</span>,
    },
    {
      Header: t.user.price,
      Cell: ({ row }) => <span className="  text-nowrap">{row.price}</span>,
    },
    {
      Header: t.common.date,
      Cell: ({ row }) => <span className="  text-nowrap">{fmtDate(row.date)}</span>,
    },
  ];

  return (
    // [推测] 原版该 tab 外层多包了一层 userPage（与其它 tab 不一致），这里保留
    <div className="userPage">
      <div>
        <div className="user-table real-user mb-3">
          <div className="user-table-top">
            <h5
              style={{
                fontWeight: 500,
                fontSize: '20px',
                marginBottom: '5px',
                marginTop: '5px',
              }}
            >
              {t.user.coinPlanHistory}
            </h5>
          </div>
          <Table
            columns={columns}
            rows={pageRows}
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
    </div>
  );
}

// ───────────────────────── VIP Plan History ─────────────────────────
function VipPlanHistory({ userId, startDate, endDate, t, lang }) {
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);

  useEffect(() => {
    setPage(1);
  }, [userId, startDate, endDate]);

  useEffect(() => {
    if (!userId) return;
    api
      .get(
        `/api/admin/vipPlan/fetchVipPlanHistory?start=${page}&limit=${size}&startDate=${startDate}&endDate=${endDate}&userId=${userId}`
      )
      .then((res) => {
        if (res.status) {
          setRows(res.data?.history || []);
          setTotal(res.data?.totalHistory || 0);
        } else {
          toast.error(res.message);
        }
      })
      .catch((err) => toast.error(err.message));
  }, [userId, startDate, endDate, page, size]);

  const columns = [
    {
      Header: t.common.no,
      Cell: ({ index }) => (
        <span className="  text-nowrap">{(page - 1) * size + index + 1}</span>
      ),
    },
    {
      Header: t.user.uniqueId,
      Cell: ({ row }) => <span className="  text-nowrap">{row.uniqueId || '-'}</span>,
    },
    {
      Header: t.user.userName,
      Cell: ({ row }) => <span className="  text-nowrap">{row.username || '-'}</span>,
    },
    {
      Header: t.user.name,
      Cell: ({ row }) => <span className="  text-nowrap">{row.name || '-'}</span>,
    },
    {
      Header: t.user.paymentGateway,
      Cell: ({ row }) => (
        <span className="  text-nowrap">{row.paymentGateway || '-'}</span>
      ),
    },
    {
      Header: t.user.price,
      Cell: ({ row }) => <span className="  text-nowrap">{row.price}</span>,
    },
    {
      Header: t.user.offerPrice,
      Cell: ({ row }) => <span className="  text-nowrap">{row.offerPrice}</span>,
    },
    {
      Header: t.user.validity,
      Cell: ({ row }) => <span className="  text-nowrap">{row.validity}</span>,
    },
    {
      Header: t.user.validityType,
      Cell: ({ row }) => <span className="  text-nowrap">{row.validityType}</span>,
    },
    {
      Header: t.common.date,
      Cell: ({ row }) => <span className="  text-nowrap">{fmtDate(row.createdAt)}</span>,
    },
  ];

  return (
    <div>
      <div className="user-table real-user mb-3">
        <div className="user-table-top">
          <h5
            style={{
              fontWeight: 500,
              fontSize: '20px',
              marginBottom: '5px',
              marginTop: '5px',
            }}
          >
            {t.user.vipPlanHistory}
          </h5>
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
  );
}

// ───────────────────────── 页面主体 ─────────────────────────
export default function ViewProfileHistory() {
  const router = useRouter();
  const userId = router.query.userId;
  const [lang, setLang] = useLang('zh');
  const t = i18n[lang];
  const [tab, setTab] = useState('Coin History');
  const [startDate, setStartDate] = useState('All');
  const [endDate, setEndDate] = useState('All');

  return (
    <Layout t={t} lang={lang} setLang={setLang}>
      <div className="userPage">
        {/* 原版 PageHeader（titleShow=false / dayAnalyticsShow=true / isBackBtn=true） */}
        <div>
          <div className="row align-items-center" style={{ color: 'white' }}>
            <div className="text-black  col-12 col-sm-12 col-md-12 col-lg-8"></div>
            <div
              className="col-12 col-sm-12 col-md-12 col-lg-4 pl-0 col-lg-4"
              style={{ paddingRight: '10px', paddingLeft: '0px' }}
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
            <div className="d-flex align-items-center justify-content-between mt-3">
              <div className="multi-user-btn ">
                <MultiButton value={tab} setValue={setTab} options={TABS}
                  label={lang === 'zh' ? '记录类型' : 'History type'} storageKey="userHistoryTab"
                  labels={lang === 'zh' ? ['金币流水', '金币订单', '会员订单'] : TABS} />
              </div>
              {/* 原版返回按钮用 Material ArrowBack（chevron 形），复刻用 tabler chevron-left */}
              <Button
                btnName={t.common.back}
                newClass="back-btn"
                btnIcon={<TablerIcon name="chevron-left" size={20} />}
                onClick={() => router.back()}
              />
            </div>
          </div>
        </div>

        {tab === 'Coin History' && (
          <CoinHistory
            userId={userId}
            startDate={startDate}
            endDate={endDate}
            t={t}
            lang={lang}
          />
        )}
        {tab === 'Coin Plan History' && (
          <CoinPlanHistory
            userId={userId}
            startDate={startDate}
            endDate={endDate}
            t={t}
            lang={lang}
          />
        )}
        {tab === 'VIP Plan History' && (
          <VipPlanHistory
            userId={userId}
            startDate={startDate}
            endDate={endDate}
            t={t}
            lang={lang}
          />
        )}
      </div>
    </Layout>
  );
}
