import React from 'react';

// 复刻原版模块 9248：受控分页器
export default function Pagination({ totalItems, itemsPerPage = 10, currentPage, onPageChange }) {
  const pages = Math.ceil(totalItems / itemsPerPage);
  if (pages <= 1) return null;

  const items = [];
  if (pages <= 3) {
    for (let p = 1; p <= pages; p += 1) items.push(p);
  } else {
    items.push(1);
    if (currentPage > 3) items.push('...');
    const start = Math.max(2, currentPage - 1);
    const end = Math.min(pages - 1, currentPage + 1);
    for (let p = start; p <= end; p += 1) {
      if (!items.includes(p)) items.push(p);
    }
    if (currentPage < pages - 2) items.push('...');
    items.push(pages);
  }

  const base = 'bg-[#FFFFFF1F] text-white';

  return (
    <div className="flex justify-center mt-4 items-center gap-1.5">
      <button
        type="button"
        onClick={() => onPageChange(Math.max(1, currentPage - 1))}
        disabled={currentPage === 1}
        className={`px-3 py-1 rounded ${base} disabled:opacity-40`}
      >
        &lt;
      </button>
      {items.map((p, i) =>
        p === '...' ? (
          <span key={`ellipsis-${i}`} className="px-3 py-1 text-gray-500">
            ...
          </span>
        ) : (
          <button
            key={`page-${p}`}
            type="button"
            onClick={() => onPageChange(p)}
            disabled={currentPage === p}
            className={`px-3 py-1 rounded ${
              currentPage === p ? 'text-red-600 bg-[rgba(255,61,93,0.20)]' : base
            }`}
          >
            {p}
          </button>
        )
      )}
      <button
        type="button"
        onClick={() => onPageChange(Math.min(pages, currentPage + 1))}
        disabled={currentPage === pages}
        className={`px-3 py-1 rounded ${base} disabled:opacity-40`}
      >
        &gt;
      </button>
    </div>
  );
}
