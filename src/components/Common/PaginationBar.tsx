import React from 'react';
import { ChevronRight, ChevronLeft } from 'lucide-react';

export interface PaginationBarProps {
  currentPage: number;
  totalItems: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (size: number) => void;
  itemLabel?: string;
  pageSizeOptions?: number[];
  scrollTargetRef?: React.RefObject<HTMLElement | null>;
}

export function paginateItems<T>(
  items: T[],
  page: number,
  pageSize: number
): { paginated: T[]; safePage: number; totalPages: number } {
  if (pageSize <= 0) {
    return { paginated: items, safePage: 1, totalPages: 1 };
  }
  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const startIdx = (safePage - 1) * pageSize;
  return {
    paginated: items.slice(startIdx, startIdx + pageSize),
    safePage,
    totalPages,
  };
}

export default function PaginationBar({
  currentPage,
  totalItems,
  pageSize,
  onPageChange,
  onPageSizeChange,
  itemLabel = 'مورد',
  pageSizeOptions = [15, 25, 50, 100, 0],
  scrollTargetRef,
}: PaginationBarProps) {
  if (totalItems === 0) return null;

  const isShowAll = pageSize <= 0;
  const totalPages = isShowAll ? 1 : Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = isShowAll ? 1 : Math.min(Math.max(1, currentPage), totalPages);
  const startItem = isShowAll ? 1 : (safePage - 1) * pageSize + 1;
  const endItem = isShowAll ? totalItems : Math.min(totalItems, safePage * pageSize);

  const goToPage = (nextPage: number) => {
    const clamped = Math.min(Math.max(1, nextPage), totalPages);
    if (clamped === safePage) return;
    onPageChange(clamped);
    if (scrollTargetRef?.current) {
      scrollTargetRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  // Build compact page list: 1 ... p-1 p p+1 ... totalPages
  const pageTokens: Array<number | 'ellipsis-left' | 'ellipsis-right'> = [];
  if (totalPages <= 7) {
    for (let i = 1; i <= totalPages; i++) pageTokens.push(i);
  } else {
    pageTokens.push(1);
    const windowStart = Math.max(2, safePage - 1);
    const windowEnd = Math.min(totalPages - 1, safePage + 1);
    if (windowStart > 2) pageTokens.push('ellipsis-left');
    for (let i = windowStart; i <= windowEnd; i++) pageTokens.push(i);
    if (windowEnd < totalPages - 1) pageTokens.push('ellipsis-right');
    pageTokens.push(totalPages);
  }

  return (
    <div
      className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 px-4 py-3 bg-slate-50/80 border-t border-slate-200 print:hidden"
      dir="rtl"
    >
      {/* Left / Top: Count summary + Page Size Selector */}
      <div className="flex flex-wrap items-center justify-between sm:justify-start gap-3 text-xs text-slate-600">
        <span className="font-medium tabular-nums">
          نمایش{' '}
          <strong className="font-bold text-slate-900">
            {startItem.toLocaleString('fa-IR')} تا {endItem.toLocaleString('fa-IR')}
          </strong>{' '}
          از{' '}
          <strong className="font-bold text-slate-900">
            {totalItems.toLocaleString('fa-IR')}
          </strong>{' '}
          {itemLabel}
        </span>

        {onPageSizeChange && (
          <label className="flex items-center gap-1.5 bg-white px-2.5 py-1.5 rounded-lg border border-slate-200 text-[11px] font-semibold text-slate-600">
            <span className="whitespace-nowrap">در هر صفحه:</span>
            <select
              value={pageSize}
              onChange={(e) => {
                onPageSizeChange(Number(e.target.value));
                onPageChange(1);
              }}
              aria-label="تعداد ردیف در هر صفحه"
              className="bg-transparent font-bold text-slate-900 outline-none cursor-pointer"
            >
              {pageSizeOptions.map((opt) => (
                <option key={opt} value={opt}>
                  {opt === 0 ? 'همه' : `${opt.toLocaleString('fa-IR')} ردیف`}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {/* Right / Bottom: Prev + Page Numbers + Next */}
      {totalPages > 1 && (
        <div className="flex items-center justify-center sm:justify-end gap-1 flex-wrap">
          <button
            type="button"
            disabled={safePage <= 1}
            onClick={() => goToPage(safePage - 1)}
            className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed text-xs font-bold text-slate-700 inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <ChevronRight size={15} />
            <span>صفحه قبل</span>
          </button>

          <div className="flex items-center gap-1 mx-0.5">
            {pageTokens.map((token) => {
              if (typeof token !== 'number') {
                return (
                  <span
                    key={token}
                    className="px-1.5 text-xs text-slate-400 select-none font-mono"
                    aria-hidden="true"
                  >
                    ...
                  </span>
                );
              }
              const isCurrent = token === safePage;
              return (
                <button
                  key={token}
                  type="button"
                  onClick={() => goToPage(token)}
                  aria-current={isCurrent ? 'page' : undefined}
                  className={`min-h-[38px] min-w-[38px] px-2.5 py-1.5 rounded-lg text-xs font-mono font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 tabular-nums ${
                    isCurrent
                      ? 'bg-slate-900 text-white shadow-xs border border-slate-900'
                      : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {token.toLocaleString('fa-IR')}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            disabled={safePage >= totalPages}
            onClick={() => goToPage(safePage + 1)}
            className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed text-xs font-bold text-slate-700 inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <span>صفحه بعد</span>
            <ChevronLeft size={15} />
          </button>
        </div>
      )}
    </div>
  );
}
