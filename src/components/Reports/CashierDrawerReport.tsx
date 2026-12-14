import React from 'react';
import { Order, Expense, SalaryPayment } from '../../lib/db';
import DailyClosingPanel from '../Common/DailyClosingPanel';

interface CashierDrawerReportProps {
  filteredOrders?: Order[];
  filteredExpenses?: Expense[];
  filteredSalaries?: SalaryPayment[];
  dateRangeText?: string;
  initialDate?: Date;
}

export default function CashierDrawerReport({
  initialDate,
}: CashierDrawerReportProps) {
  return (
    <div className="space-y-4 animate-in fade-in" dir="rtl">
      <div className="bg-white rounded-2xl border border-black/[0.07] p-4 sm:p-5">
        <h2 className="text-base font-bold text-neutral-900">
          بستن صندوق روزانه، مانده هر کارت / بانک و تسویه حساب صندوق
        </h2>
        <p className="text-xs text-neutral-500 mt-1">
          بررسی دقیق دریافتی کارتخوان هر بانک و حساب به تفکیک، مانده پایان روز هر کارت، جمع با صندوق نقدی، شمارش فیزیکی و ثبت دائمی سند بستن روزانه
        </p>
      </div>

      <DailyClosingPanel initialDate={initialDate} canClose={true} />
    </div>
  );
}
