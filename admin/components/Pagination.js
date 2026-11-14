import ReactPaginate from 'react-paginate';
import { translate } from '../lib/i18n';

// 原版分页：custom-pagination + react-paginate
// type: 'server' | 'client'
export default function Pagination({
  type = 'server',
  total,
  rowsPerPage,
  activePage,
  onPageChange,
  onRowsPerPageChange,
  lang = 'zh',
}) {
  const t = (key, def, params) => {
    const v = translate(lang, key, params);
    return v === key ? def : v;
  };
  const pageCount = Math.ceil(total / rowsPerPage);
  if (total <= 0) return null;
  return (
    <div className="row gx-0 custom-pagination m-0 w-100 p-3 align-items-center">
      <div className="d-flex align-items-center w-50">
        <p className="text-muted mb-0">{t('common.rowsPerPage', 'Row Per Page:')}</p>
        <select
          className="form-select mx-2 pageOption"
          value={rowsPerPage}
          onChange={(e) => onRowsPerPageChange(Number(e.target.value))}
          style={{ width: '80px' }}
        >
          <option value={5}>5</option>
          <option value={10}>10</option>
          <option value={15}>15</option>
          <option value={20}>20</option>
          <option value={total}>{t('common.all', 'All')}</option>
        </select>
      </div>
      <div className="col pagination d-flex gap-2 justify-content-end align-items-center">
        <p
          style={{
            marginBottom: '0px',
            color: '1F1F1F',
            fontSize: type === 'server' ? '15px' : '16px',
            fontWeight: '500',
          }}
        >
          {t('common.showingPages', 'Showing {x} out of {y} pages', { x: activePage, y: pageCount })}
        </p>
        <ReactPaginate
          activePage={activePage}
          itemsCountPerPage={rowsPerPage}
          totalItemsCount={total}
          pageRangeDisplayed={3}
          onChange={(e) => onPageChange(e.selected + 1)}
          itemClass="page-item"
        />
      </div>
    </div>
  );
}
