import { useApp } from '../lib/store';

export default function Pagination({ totalItems, itemsPerPage = 10, currentPage, onPageChange }) {
  const { t } = useApp();
  const pages = Math.ceil(totalItems / itemsPerPage);
  if (pages <= 1) return null;

  const start = Math.max(1, Math.min(currentPage - 1, pages - 2));
  const end = Math.min(pages, start + 2);
  const numbers = [...new Set([1, start, start + 1, end, pages])];
  const button = (n) => (
    <button key={n} type="button" aria-current={n === currentPage ? 'page' : undefined}
      aria-label={t('search.page', { n })} disabled={n === currentPage}
      className={n < start || n > end ? 'page-edge' : undefined} onClick={() => onPageChange(n)}>
      {n}
    </button>
  );
  return (
    <nav className="search-pager" aria-label={t('navigation.search')}>
      <button type="button" disabled={currentPage === 1} aria-label={t('search.prevPage')}
        onClick={() => onPageChange(currentPage - 1)}><span aria-hidden="true">‹</span></button>
      {numbers.map((n, i) => n - numbers[i - 1] > 1
        ? [<span key={'gap-' + n} className="page-edge" aria-hidden="true">…</span>, button(n)]
        : button(n))}
      <button type="button" disabled={currentPage === pages} aria-label={t('search.nextPage')}
        onClick={() => onPageChange(currentPage + 1)}><span aria-hidden="true">›</span></button>
    </nav>
  );
}
