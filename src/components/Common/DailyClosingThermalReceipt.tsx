import React from 'react';
import { format as formatJalali } from 'date-fns-jalali';
import { AppSettings, DailyClosing } from '../../lib/db';
import { DailyRegisterSummary } from '../../lib/dailyClosingService';
import { getCurrencyLabel, toSafeMoney } from '../../lib/utils';

export interface DailyClosingThermalReceiptProps {
  summary: DailyRegisterSummary;
  settings?: AppSettings;
  existingClosing: DailyClosing | null;
  openingCash: number;
  expectedBookCash: number;
  physicalCash: number | null;
  cashDiscrepancy: number | null;
  notes?: string;
  operatorName?: string;
  paperWidth?: '80mm' | '58mm';
}

function formatNum(val: number): string {
  return toSafeMoney(val).toLocaleString('fa-IR');
}

function formatSignedNum(val: number): string {
  const safe = toSafeMoney(val);
  if (safe > 0) return `+${safe.toLocaleString('fa-IR')}`;
  if (safe < 0) return `-${Math.abs(safe).toLocaleString('fa-IR')}`;
  return '۰';
}

function formatShortCard(cardNumber?: string, accountNumber?: string): string {
  const card = (cardNumber || '').replace(/\s+/g, '');
  if (card.length >= 4) return `کارت ${card.slice(-4)}`;
  const acc = (accountNumber || '').trim();
  if (acc.length >= 4) return `حساب ${acc.slice(-6)}`;
  return '';
}

export const DailyClosingThermalReceipt = React.forwardRef<HTMLDivElement, DailyClosingThermalReceiptProps>(
  (
    {
      summary,
      settings,
      existingClosing,
      openingCash,
      expectedBookCash,
      physicalCash,
      cashDiscrepancy,
      notes,
      operatorName,
      paperWidth,
    },
    ref
  ) => {
    const resolvedPaperWidth = paperWidth || settings?.receiptSettings?.paperWidth || '80mm';
    const is58mm = resolvedPaperWidth === '58mm';
    const currencyLabel = getCurrencyLabel();
    const storeName =
      settings?.receiptSettings?.restaurantName || settings?.restaurantName || 'آرکا سیستم';

    const now = new Date();
    let printDateStr = '';
    let printTimeStr = '';
    try {
      printDateStr = formatJalali(now, 'yyyy/MM/dd');
      printTimeStr = formatJalali(now, 'HH:mm');
    } catch {
      printDateStr = now.toLocaleDateString('fa-IR');
      printTimeStr = now.toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
    }

    let closedAtStr = '';
    if (existingClosing?.status === 'closed' && existingClosing.closedAt) {
      try {
        closedAtStr = formatJalali(new Date(existingClosing.closedAt), 'HH:mm');
      } catch {
        closedAtStr = '';
      }
    }

    const statusLabel =
      existingClosing?.status === 'closed'
        ? 'بسته‌شده (نهایی)'
        : existingClosing?.status === 'reopened'
        ? 'بازگشایی‌شده'
        : 'پیش‌نویس (باز)';

    const responsibleName =
      (existingClosing?.status === 'closed' ? existingClosing.closedByName : '') ||
      operatorName ||
      'صندوق‌دار';

    const totalPosCount = summary.bankBreakdown.reduce((sum, b) => sum + b.cardSalesCount, 0);

    const hasOtherChannels =
      summary.snappfoodSalesTotal > 0 ||
      summary.walletSalesTotal > 0 ||
      summary.creditSalesTotal > 0 ||
      summary.chequeSalesTotal > 0;

    return (
      <div
        ref={ref}
        dir="rtl"
        className={`daily-closing-thermal-wrapper w-full mx-auto bg-white text-black font-sans box-border select-none ${
          is58mm ? 'max-w-[52mm] text-[9.5px] leading-[1.35] px-[1mm] py-[1.5mm]' : 'max-w-[72mm] text-[11px] leading-[1.4] px-[1.5mm] py-[2mm]'
        }`}
      >
        {/* Header */}
        <div className="text-center border-b border-dashed border-black pb-2 mb-2">
          <div className={`font-black tracking-tight ${is58mm ? 'text-[12.5px]' : 'text-[14.5px]'}`}>
            {storeName}
          </div>
          <div
            className={`mt-1.5 py-1 px-1.5 bg-black text-white font-black rounded-sm ${
              is58mm ? 'text-[10px]' : 'text-[11.5px]'
            }`}
          >
            گزارش بستن صندوق (Z-REPORT)
          </div>
          <div className="mt-1.5 flex items-center justify-between text-[9.5px] font-bold">
            <span>تاریخ صندوق: {summary.jalaliDate}</span>
            <span>واحد: {currencyLabel}</span>
          </div>
        </div>

        {/* Meta Info */}
        <div className="border-b border-dashed border-black pb-1.5 mb-2 space-y-0.5 text-[9.5px]">
          <div className="flex items-center justify-between gap-1">
            <span>وضعیت سند:</span>
            <span className="font-black">{statusLabel}</span>
          </div>
          <div className="flex items-center justify-between gap-1">
            <span>مسئول صندوق:</span>
            <span className="font-bold truncate max-w-[60%]">{responsibleName}</span>
          </div>
          {closedAtStr && (
            <div className="flex items-center justify-between gap-1">
              <span>ساعت بستن صندوق:</span>
              <span className="font-mono font-bold tabular-nums" dir="ltr">
                {closedAtStr}
              </span>
            </div>
          )}
          <div className="flex items-center justify-between gap-1">
            <span>تعداد فاکتور تسویه‌شده:</span>
            <span className="font-mono font-black tabular-nums">
              {summary.ordersCount.toLocaleString('fa-IR')} عدد
            </span>
          </div>
          {summary.cancelledOrdersCount > 0 && (
            <div className="flex items-center justify-between gap-1">
              <span>فاکتور لغوشده:</span>
              <span className="font-mono font-bold tabular-nums">
                {summary.cancelledOrdersCount.toLocaleString('fa-IR')} عدد
              </span>
            </div>
          )}
          <div className="flex items-center justify-between gap-1">
            <span>زمان چاپ فیش:</span>
            <span className="font-mono tabular-nums" dir="ltr">
              {printDateStr} {printTimeStr}
            </span>
          </div>
        </div>

        {/* Section 1: Sales Summary */}
        <div className="border-b border-dashed border-black pb-2 mb-2">
          <div className="font-black text-center border-b border-black pb-0.5 mb-1.5">
            خلاصه فروش روز
          </div>
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-1">
              <span>فروش کارتخوان ({totalPosCount.toLocaleString('fa-IR')} فیش):</span>
              <span className="font-mono font-bold tabular-nums" dir="ltr">
                {formatNum(summary.totalCardSales)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-1">
              <span>فروش نقدی صندوق:</span>
              <span className="font-mono font-bold tabular-nums" dir="ltr">
                {formatNum(summary.totalCashSales)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-1 pt-1 border-t border-dotted border-black font-black">
              <span>جمع کارتخوان + نقدی:</span>
              <span className="font-mono tabular-nums" dir="ltr">
                {formatNum(summary.combinedCardAndCashSales)}
              </span>
            </div>

            {hasOtherChannels && (
              <div className="pt-1 mt-1 border-t border-dotted border-black space-y-0.5 text-[9.5px]">
                {summary.snappfoodSalesTotal > 0 && (
                  <div className="flex items-center justify-between gap-1">
                    <span>فروش اسنپ‌فود:</span>
                    <span className="font-mono font-bold tabular-nums" dir="ltr">
                      {formatNum(summary.snappfoodSalesTotal)}
                    </span>
                  </div>
                )}
                {summary.walletSalesTotal > 0 && (
                  <div className="flex items-center justify-between gap-1">
                    <span>تسویه از کیف پول:</span>
                    <span className="font-mono font-bold tabular-nums" dir="ltr">
                      {formatNum(summary.walletSalesTotal)}
                    </span>
                  </div>
                )}
                {summary.creditSalesTotal > 0 && (
                  <div className="flex items-center justify-between gap-1">
                    <span>فروش نسیه مشتریان:</span>
                    <span className="font-mono font-bold tabular-nums" dir="ltr">
                      {formatNum(summary.creditSalesTotal)}
                    </span>
                  </div>
                )}
                {summary.chequeSalesTotal > 0 && (
                  <div className="flex items-center justify-between gap-1">
                    <span>فروش با چک:</span>
                    <span className="font-mono font-bold tabular-nums" dir="ltr">
                      {formatNum(summary.chequeSalesTotal)}
                    </span>
                  </div>
                )}
              </div>
            )}

            <div className="flex items-center justify-between gap-1 pt-1 border-t border-solid border-black font-black">
              <span>جمع کل فروش روز:</span>
              <span className="font-mono tabular-nums" dir="ltr">
                {formatNum(summary.grossSalesTotal)}
              </span>
            </div>
          </div>
        </div>

        {/* Section 2: Per-Card / Bank Accounts */}
        <div className="border-b border-dashed border-black pb-2 mb-2">
          <div className="font-black text-center border-b border-black pb-0.5 mb-1.5">
            تفکیک کارتخوان / حساب‌های بانکی
          </div>

          {summary.bankBreakdown.length === 0 ? (
            <div className="text-center text-[9.5px] py-1">حساب بانکی ثبت نشده است.</div>
          ) : (
            <div className="space-y-1.5">
              {summary.bankBreakdown.map((bank) => {
                const sub = formatShortCard(bank.cardNumber, bank.accountNumber);
                return (
                  <div
                    key={bank.bankAccountId}
                    className="pb-1.5 border-b border-dotted border-black last:border-b-0 last:pb-0"
                  >
                    <div className="flex items-center justify-between gap-1 font-black">
                      <span className="truncate">
                        {bank.bankName}
                        {sub ? ` (${sub})` : ''}
                      </span>
                      <span className="text-[9px] font-bold shrink-0">
                        {bank.cardSalesCount.toLocaleString('fa-IR')} فیش
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-1 text-[9.5px] mt-0.5">
                      <span>فروش پوز امروز:</span>
                      <span className="font-mono font-bold tabular-nums" dir="ltr">
                        {formatNum(bank.cardSalesAmount)}
                      </span>
                    </div>
                    {bank.otherInflows > 0 && (
                      <div className="flex items-center justify-between gap-1 text-[9.5px]">
                        <span>سایر واریزی:</span>
                        <span className="font-mono tabular-nums" dir="ltr">
                          +{formatNum(bank.otherInflows)}
                        </span>
                      </div>
                    )}
                    {bank.outflows > 0 && (
                      <div className="flex items-center justify-between gap-1 text-[9.5px]">
                        <span>خروجی حساب:</span>
                        <span className="font-mono tabular-nums" dir="ltr">
                          -{formatNum(bank.outflows)}
                        </span>
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-1 text-[9.5px] font-bold">
                      <span>مانده پایان روز کارت:</span>
                      <span className="font-mono font-black tabular-nums" dir="ltr">
                        {formatNum(bank.endOfDayBalance)}
                      </span>
                    </div>
                  </div>
                );
              })}

              <div className="flex items-center justify-between gap-1 pt-1 border-t border-solid border-black font-black">
                <span>جمع مانده کارت‌ها:</span>
                <span className="font-mono tabular-nums" dir="ltr">
                  {formatNum(summary.totalBankEndBalances)}
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Section 3: Cash Drawer & Reconciliation */}
        <div className="border-b border-dashed border-black pb-2 mb-2">
          <div className="font-black text-center border-b border-black pb-0.5 mb-1.5">
            گردش و تطبیق صندوق نقدی
          </div>

          {summary.cashBoxBreakdown.length > 1 && (
            <div className="mb-1.5 pb-1.5 border-b border-dotted border-black space-y-1 text-[9.5px]">
              {summary.cashBoxBreakdown.map((cb) => {
                const cbOut = toSafeMoney(cb.cashExpenses + cb.cashSalaries + cb.otherOutflows);
                return (
                  <div key={cb.cashBoxId}>
                    <div className="flex items-center justify-between font-bold">
                      <span className="truncate">{cb.name}</span>
                      <span className="font-mono tabular-nums" dir="ltr">
                        {formatNum(cb.endOfDayBalance)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-[9px]">
                      <span>فروش: {formatNum(cb.cashSalesAmount)}</span>
                      <span>خروجی: {formatNum(cbOut)}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div className="space-y-1">
            <div className="flex items-center justify-between gap-1">
              <span>موجودی اولیه اول وقت:</span>
              <span className="font-mono font-bold tabular-nums" dir="ltr">
                {formatNum(openingCash)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-1">
              <span>+ فروش نقدی امروز:</span>
              <span className="font-mono font-bold tabular-nums" dir="ltr">
                +{formatNum(summary.totalCashSales)}
              </span>
            </div>
            {summary.totalCashOtherInflows > 0 && (
              <div className="flex items-center justify-between gap-1">
                <span>+ سایر واریزی نقدی:</span>
                <span className="font-mono font-bold tabular-nums" dir="ltr">
                  +{formatNum(summary.totalCashOtherInflows)}
                </span>
              </div>
            )}
            <div className="flex items-center justify-between gap-1">
              <span>- خروجی نقدی (هزینه/حقوق):</span>
              <span className="font-mono font-bold tabular-nums" dir="ltr">
                -{formatNum(summary.totalCashOutflows)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-1 pt-1 border-t border-dotted border-black font-black">
              <span>مانده دفتری مورد انتظار:</span>
              <span className="font-mono tabular-nums" dir="ltr">
                {formatNum(expectedBookCash)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-1 font-black">
              <span>شمارش فیزیکی کشو:</span>
              <span className="font-mono tabular-nums" dir="ltr">
                {physicalCash !== null ? formatNum(physicalCash) : 'ثبت‌نشده'}
              </span>
            </div>

            {/* Discrepancy Highlight Box */}
            <div className="mt-1.5 p-1.5 border border-black rounded-sm flex items-center justify-between gap-1 font-black">
              <span>
                {cashDiscrepancy === null
                  ? 'مغایرت صندوق:'
                  : cashDiscrepancy === 0
                  ? 'وضعیت: تطابق کامل'
                  : cashDiscrepancy < 0
                  ? 'کسری صندوق:'
                  : 'فزونی صندوق:'}
              </span>
              <span className="font-mono tabular-nums" dir="ltr">
                {cashDiscrepancy !== null ? formatSignedNum(cashDiscrepancy) : 'ثبت‌نشده'}
              </span>
            </div>
          </div>
        </div>

        {/* Section 4: Grand Combined Totals Box */}
        <div className="border-2 border-black p-1.5 mb-2 space-y-1">
          <div className="flex items-center justify-between gap-1 font-black">
            <span>جمع فروش (کارت + نقدی):</span>
            <span className="font-mono tabular-nums" dir="ltr">
              {formatNum(summary.combinedCardAndCashSales)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-1 pt-1 border-t border-dashed border-black font-black">
            <span>کل مانده کارت‌ها + صندوق:</span>
            <span className="font-mono tabular-nums" dir="ltr">
              {formatNum(summary.combinedBankAndCashBalances)}
            </span>
          </div>
          <div className="text-center text-[9px] font-bold pt-0.5">
            (تمامی مبالغ به {currencyLabel})
          </div>
        </div>

        {/* Optional Shift Notes */}
        {notes && notes.trim() !== '' && (
          <div className="border-b border-dashed border-black pb-1.5 mb-2 text-[9.5px]">
            <div className="font-black mb-0.5">توضیحات شیفت:</div>
            <div className="whitespace-pre-wrap break-words">{notes.trim()}</div>
          </div>
        )}

        {/* Signatures & Cutter Padding */}
        <div className="grid grid-cols-2 gap-3 pt-2 pb-4 text-center text-[9px] font-bold">
          <div>
            <div>امضای تحویل‌دهنده</div>
            <div className="mt-7 border-b border-dotted border-black" />
          </div>
          <div>
            <div>امضای مدیر / تحویل‌گیرنده</div>
            <div className="mt-7 border-b border-dotted border-black" />
          </div>
        </div>

        <div className="text-center text-[8.5px] border-t border-dashed border-black pt-1.5 pb-4">
          آرکا سیستم · گزارش رسمی بستن صندوق ({resolvedPaperWidth})
        </div>
      </div>
    );
  }
);

DailyClosingThermalReceipt.displayName = 'DailyClosingThermalReceipt';
