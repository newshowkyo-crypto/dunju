// 原版通用表格：primeMain table-custom > primeTable text-center
// columns: [{ Header, body?, Cell? }]；rows: 数据数组
export default function Table({ columns, rows, rowKey, emptyText = '暂无数据！', colSpan }) {
  return (
    <div className="primeMain table-custom">
      <table width="100%" className="primeTable text-center">
        <thead className="" style={{ zIndex: 1, position: 'sticky', top: 0 }}>
          <tr className="text-black">
            {columns.map((c, i) => (
              <th className=" text-nowrap" key={i}>
                <div className="table-head"> {c.Header}</div>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows && rows.length > 0 ? (
            rows.map((row, rIdx) => (
              <tr key={rowKey ? row[rowKey] : rIdx}>
                {columns.map((c, cIdx) => (
                  <td key={cIdx}>
                    {c.Cell ? (
                      c.Cell({ row, index: rIdx })
                    ) : (
                      <span className="text-capitalize cursorPointer">
                        {row[c.body] != null && row[c.body] !== ''
                          ? String(row[c.body])
                          : '-'}
                      </span>
                    )}
                  </td>
                ))}
              </tr>
            ))
          ) : (
            <tr>
              <td
                colSpan={colSpan || columns.length}
                className="text-center"
                style={{ borderBottom: 'none', padding: 20 }}
              >
                {emptyText}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
