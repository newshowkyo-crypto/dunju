import { uiText } from '../lib/i18n';
export default function Table({
  columns, rows, rowKey, emptyText, loading, error, onRetry, lang = 'zh',
}) {
  if (loading || error || !rows?.length) {
    return (
      <div className="ops-table-state" role={error ? 'alert' : 'status'}>
        {loading ? (uiText(lang, '正在加载…', 'Loading…')) : error || emptyText || uiText(lang, '暂无数据', 'No data found!')}
        {!loading && error && onRetry && (
          <button type="button" className="ops-primary" onClick={onRetry}>{uiText(lang, '重试', 'Retry')}</button>
        )}
      </div>
    );
  }
  return (
    <div className="primeMain table-custom ops-table">
      <table className="primeTable text-center" role="table">
        <thead role="rowgroup">
          <tr role="row">
            {columns.map((c, i) => (
              <th scope="col" role="columnheader" key={i}>{c.Header}</th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map((row, index) => (
            <tr key={row[rowKey || '_id'] ?? index} role="row">
              {columns.map((c, i) => (
                <td key={i} role="cell">
                  <span className="ops-cell-label" aria-hidden="true">{c.Header}</span>
                  <div className="ops-cell-value">
                    {c.Cell ? c.Cell({ row, index }) : row[c.body] != null && row[c.body] !== ''
                      ? String(row[c.body]) : '—'}
                  </div>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
