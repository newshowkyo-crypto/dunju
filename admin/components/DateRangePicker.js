import { useEffect, useRef, useState } from 'react';

const fmt = (d) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

// 与原版 DateRangePicker 的预设区间一致（i18n key: misc.today 等）
export const RANGES = (t) => [
  { key: 'All', label: t.misc.all, start: 'All', end: 'All' },
  { key: 'Today', label: t.misc.today, start: () => fmt(new Date()), end: () => fmt(new Date()) },
  {
    key: 'Yesterday',
    label: t.misc.yesterday,
    start: () => fmt(new Date(Date.now() - 86400000)),
    end: () => fmt(new Date(Date.now() - 86400000)),
  },
  {
    key: 'Last 7 Days',
    label: t.misc.last7Days,
    start: () => fmt(new Date(Date.now() - 6 * 86400000)),
    end: () => fmt(new Date()),
  },
  {
    key: 'Last 30 Days',
    label: t.misc.last30Days,
    start: () => fmt(new Date(Date.now() - 29 * 86400000)),
    end: () => fmt(new Date()),
  },
  {
    key: 'This Month',
    label: t.misc.thisMonth,
    start: () => fmt(new Date(new Date().getFullYear(), new Date().getMonth(), 1)),
    end: () => fmt(new Date()),
  },
  {
    key: 'Last Month',
    label: t.misc.lastMonth,
    start: () => fmt(new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1)),
    end: () => fmt(new Date(new Date().getFullYear(), new Date().getMonth(), 0)),
  },
];

// 原版日期区间选择器（readonly 输入框 + 预设下拉 + 自定义起止）
export default function DateRangePicker({ startDate, endDate, setStartDate, setEndDate, t }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const [customStart, setCustomStart] = useState(startDate === 'All' ? '' : startDate);
  const [customEnd, setCustomEnd] = useState(endDate === 'All' ? '' : endDate);
  const ranges = RANGES(t);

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
      ? t.common.selectDateRange
      : `${startDate} ~ ${endDate}`;

  return (
    <div className="date-range-box" ref={ref} style={{ position: 'relative' }}>
      <input
        type="text"
        readOnly
        placeholder={t.common.selectDateRange}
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
          {ranges.map((r) => (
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
              {t.common.ok}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
