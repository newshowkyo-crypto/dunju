import { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import Layout from '../components/Layout';
import TablerIcon from '../components/TablerIcon';
import Table from '../components/Table';
import Pagination from '../components/Pagination';
import Button from '../components/Button';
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

// 某用户的金币套餐购买记录（原版本页从 sessionStorage 读取，这里按 API 合约取数）
export default function CoinPlanHistory() {
  const router = useRouter();
  const [lang, setLang] = useLang('zh');
  const t = i18n[lang];
  const [rows, setRows] = useState([]);
  const [name, setName] = useState('');
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [startDate, setStartDate] = useState('All');
  const [endDate, setEndDate] = useState('All');

  const load = () => {
    const userId = router.query.userId || '';
    api
      .get(
        `/api/admin/coinPlan/fetchCoinplanHistory?start=${page}&limit=${size}&startDate=${startDate}&endDate=${endDate}&userId=${userId}`
      )
      .then((res) => {
        if (res.status) {
          const first = res.history && res.history[0];
          setRows((first && first.coinPlanPurchase) || []);
          setName((first && first.name) || '');
          setTotal(res.totalHistory || 0);
        }
      })
      .catch((err) => toast.error(err.message));
  };

  useEffect(() => {
    if (!router.isReady) return;
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router.isReady, router.query.userId, page, size, startDate, endDate]);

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
      Cell: ({ row }) => <span className="text-nowrap">{row.uniqueId || '-'}</span>,
    },
    {
      Header: t.plan.priceDollar,
      body: 'price',
      Cell: ({ row }) => <span className="  text-nowrap">{row.price || '-'}</span>,
    },
    {
      Header: t.plan.coin,
      body: 'coin',
      Cell: ({ row }) => <span className="  text-nowrap">{row.coin || '-'}</span>,
    },
    {
      Header: t.common.date,
      body: 'date',
      Cell: ({ row }) => <span className="  text-nowrap">{fmtDate(row.date)}</span>,
    },
  ];

  return (
    <Layout t={t} lang={lang} setLang={setLang}>
      <div className="userPage">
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
              {t.plan.coinPlanPurchaseHistory.replace('{name}', name)}
            </h5>
            <Button
              btnName={t.common.back}
              newClass="back-btn"
              btnIcon={<TablerIcon name="arrow-back" size={20} className="" />}
              onClick={() => router.back()}
            />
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
    </Layout>
  );
}
