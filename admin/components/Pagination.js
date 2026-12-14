import { uiText } from '../lib/i18n';
// 固定最多五个数字或跳页位置，窄屏下也能在一行保留首页与末页。
function pageSlots(page, count) {
  if (count <= 5) return Array.from({ length: count }, (_, i) => i + 1);
  if (page < 3) return [1, 2, 3, 'forward', count];
  if (page > count - 2) return [1, 'back', count - 2, count - 1, count];
  return [1, page === 3 ? 2 : 'back', page, page === count - 2 ? count - 1 : 'forward', count];
}

export default function Pagination({
  type = 'server',
  total,
  rowsPerPage,
  activePage,
  onPageChange,
  onRowsPerPageChange,
  lang = 'zh',
}) {
  const count = Math.ceil(total / rowsPerPage);
  if (!total || !Number.isFinite(count) || count < 1) return null;
  const page = Math.min(count, Math.max(1, activePage));
  const sizes = new Set([5, 10, 15, 20, rowsPerPage]);
  // 仅客户端列表已持有全量数据，服务端列表遵循接口的分页上限。
  if (type === 'client') sizes.add(total);
  return (
    <nav className="ops-pagination" aria-label={uiText(lang, '列表分页', 'Pagination')}>
      <label>
        {uiText(lang, '每页', 'Rows')}
        <select value={rowsPerPage} onChange={(e) => onRowsPerPageChange(Number(e.target.value))}>
          {[...sizes].sort((a, b) => a - b).map((n) => (
            <option value={n} key={n}>{type === 'client' && n === total ? (uiText(lang, '全部', 'All')) : n}</option>
          ))}
        </select>
      </label>
      <span aria-live="polite">{(page - 1) * rowsPerPage + 1}–{Math.min(page * rowsPerPage, total)} / {total}</span>
      {count > 1 && <ul>
        <li className="previous">
          <button type="button" aria-label={uiText(lang, '上一页', 'Previous page')} disabled={page === 1}
            onClick={() => onPageChange(page - 1)}>‹</button>
        </li>
        {pageSlots(page, count).map((slot) => {
          const jump = typeof slot !== 'number';
          const n = !jump ? slot : slot === 'back' ? Math.max(2, page - 3) : Math.min(count - 1, page + 3);
          const label = uiText(lang, '第 {n} 页', 'Page {n}').replace('{n}', n);
          return (
            <li key={slot} className={page === n ? 'selected' : undefined}>
              <button type="button" aria-current={page === n ? 'page' : undefined}
                aria-label={jump ? (uiText(lang, '跳至', 'Jump to ')) + label : label}
                onClick={() => { if (page !== n) onPageChange(n); }}>
                {jump ? '…' : n}
              </button>
            </li>
          );
        })}
        <li className="next">
          <button type="button" aria-label={uiText(lang, '下一页', 'Next page')} disabled={page === count}
            onClick={() => onPageChange(page + 1)}>›</button>
        </li>
      </ul>}
    </nav>
  );
}
