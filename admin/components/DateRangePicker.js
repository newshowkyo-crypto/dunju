import { useId, useRef, useState } from 'react';

export function RANGES(t, utc = false) {
  const now = new Date();
  const y = utc ? now.getUTCFullYear() : now.getFullYear();
  const m = utc ? now.getUTCMonth() : now.getMonth();
  const d = utc ? now.getUTCDate() : now.getDate();
  const date = (day, month = m) => new Date(Date.UTC(y, month, day)).toISOString().slice(0, 10);
  return [
    { label: t.common.all, start: 'All', end: 'All' },
    { label: t.misc.today, start: date(d), end: date(d) },
    { label: t.misc.yesterday, start: date(d - 1), end: date(d - 1) },
    { label: t.misc.last7Days, start: date(d - 6), end: date(d) },
    { label: t.misc.last30Days, start: date(d - 29), end: date(d) },
    { label: t.misc.thisMonth, start: date(1), end: date(d) },
    { label: t.misc.lastMonth, start: date(1, m - 1), end: date(0) },
  ];
}

export default function DateRangePicker({ startDate, endDate, setStartDate, setEndDate, t, utc = false }) {
  const title = useId();
  const dialog = useRef(null);
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const invalid = !!customEnd && customStart > customEnd;
  const ranges = RANGES(t, utc);
  const label = startDate === 'All' ? t.common.all : startDate + ' – ' + endDate;
  const open = () => {
    setCustomStart(startDate === 'All' ? '' : startDate);
    setCustomEnd(endDate === 'All' ? '' : endDate);
    dialog.current.showModal();
  };
  function pick(start, end) {
    setStartDate(start);
    setEndDate(end);
    dialog.current.close();
  }
  return (
    <>
      <button type="button" className="ops-period" aria-haspopup="dialog" onClick={open}
        aria-label={t.common.selectDateRange + ' · ' + label}>
        <i className="bi bi-calendar3" aria-hidden="true" /> {label} <i className="bi bi-chevron-down" aria-hidden="true" />
      </button>
      <dialog ref={dialog} className="ops-period-dialog" aria-labelledby={title}>
        <header className="ops-heading">
          <h2 id={title}>{t.common.selectDateRange}{utc && ' · UTC'}</h2>
          <button type="button" aria-label={t.common.close} onClick={() => dialog.current.close()}><i className="bi bi-x-lg" /></button>
        </header>
        <div className="ops-period-presets">
          {ranges.map(({ start, end, label: name }) => (
            <button type="button" key={name} aria-pressed={startDate === start && endDate === end}
              onClick={() => pick(start, end)}>{name}</button>
          ))}
        </div>
        <label>{t.common.fromDate}<input type="date" value={customStart} onChange={(e) => setCustomStart(e.target.value)} /></label>
        <label>{t.common.toDate}<input type="date" value={customEnd} onChange={(e) => setCustomEnd(e.target.value)} /></label>
        {invalid && <p role="alert">{t.common.reversedDates}</p>}
        <button type="button" className="ops-primary" disabled={!customStart || !customEnd || invalid}
          onClick={() => pick(customStart, customEnd)}>{t.common.ok}</button>
      </dialog>
    </>
  );
}
