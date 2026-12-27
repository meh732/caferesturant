import React, { useState, useMemo, useRef, useEffect } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, Expense, Employee, SalaryPayment, Order, Warehouse, RawMaterial, WarehouseTransfer, Recipe, reversePurchaseStockForExpense } from '../../lib/db';
import { formatCurrency, getCurrencyLabel } from '../../lib/utils';
import { 
  Calculator, Plus, ShoppingBag, Receipt, Users, TrendingUp, TrendingDown,
  DollarSign, Calendar, Search, Filter, CheckCircle2, Clock, Trash2, Edit2,
  FileText, ArrowDownRight, ArrowUpRight, Wallet, Printer, Download, Eye,
  Building, UserCheck, AlertCircle, Percent, Building2, Layers, ArrowLeftRight,
  Utensils, FileSpreadsheet, Package, ClipboardCheck, Sparkles, BookOpen,
  Scale, Activity, HelpCircle, Lightbulb, ChevronDown, ChevronUp, LayoutGrid, Keyboard, Lock
} from 'lucide-react';
import {
  useWorkspaceFormKeyboardNav,
  findTopmostModalOverlay,
  isTypingTarget
} from '../../lib/keyboardNav';
import PurchaseExpenseModal from './PurchaseExpenseModal';
import EmployeeModal from './EmployeeModal';
import SalaryPaymentModal from './SalaryPaymentModal';
import WarehouseModal from './WarehouseModal';
import RawMaterialModal from './RawMaterialModal';
import WarehouseTransferModal from './WarehouseTransferModal';
import TransferReceiptModal from './TransferReceiptModal';
import RecipeModal from './RecipeModal';
import WarehouseStockAdjustModal from './WarehouseStockAdjustModal';
import WarehousesInventoryTab from './WarehousesInventoryTab';
import WarehouseTransfersTab from './WarehouseTransfersTab';
import ProductionRecipesTab from './ProductionRecipesTab';
import StockKardexTab from './StockKardexTab';
import BankingAndCashTab from './BankingAndCashTab';
import BankStatementTab from './BankStatementTab';
import ChequesTab from './ChequesTab';
import BankAccountModal from './BankAccountModal';
import CashBoxModal from './CashBoxModal';
import ChequeModal from './ChequeModal';
import ChequeBookModal from './ChequeBookModal';
import PartyStatementTab from './PartyStatementTab';
import ChartOfAccountsTab from './ChartOfAccountsTab';
import JournalEntriesTab from './JournalEntriesTab';
import GeneralLedgerTab from './GeneralLedgerTab';
import FinancialStatementsTab from './FinancialStatementsTab';
import FinancialKpiDashboardTab from './FinancialKpiDashboardTab';
import FiscalYearTab from './FiscalYearTab';
import AccountingBeginnerGuideModal from './AccountingBeginnerGuideModal';
import PaginationBar, { paginateItems } from '../Common/PaginationBar';
import { AppleSwitch } from '../Common/AppleSwitch';
import {
  syncHistoricalJournalEntries,
  recordExpenseJournalEntry,
  deleteExpenseJournalEntry,
  deleteSalaryJournalEntry
} from '../../lib/accountingJournalService';
import {
  reverseExpensePayment,
  processExpensePayment,
  reverseSalaryPayment
} from '../../lib/accountingServices';
import {
  isDateInFiscalYear,
  doesChequeBelongToFiscalYear,
  assertFiscalYearOpenForDate
} from '../../lib/fiscalYearService';
import { 
  format, startOfDay, endOfDay, subDays, startOfWeek, endOfWeek, 
  startOfMonth, endOfMonth, isWithinInterval 
} from 'date-fns-jalali';
import DatePicker from "react-multi-date-picker";
import persian from "react-date-object/calendars/persian";
import persian_fa from "react-date-object/locales/persian_fa";
import DateObject from "react-date-object";

import { useAuth } from '../../context/AuthContext';
import { useFiscalYear } from '../../context/FiscalYearContext';
import { calculateFinancialMetrics } from '../../lib/financialServices';
import { printReportPDF } from '../../lib/reportExporter';

export type AccountingSubTab = 
  | 'financial_kpi'
  | 'financial_statements'
  | 'journal_entries'
  | 'general_ledger'
  | 'chart_of_accounts'
  | 'banking_cash'
  | 'cheques_management'
  | 'bank_statement'
  | 'warehouses_inventory'
  | 'transfers'
  | 'production_recipes'
  | 'purchases_expenses'
  | 'stock_kardex'
  | 'profit_loss'
  | 'staff_payroll'
  | 'parties_report'
  | 'fiscal_years';

export type AccountingCategoryGroup = 'overview' | 'daily_ops' | 'treasury' | 'inventory' | 'formal_ledgers';

const SUB_TAB_TO_CATEGORY: Record<AccountingSubTab, AccountingCategoryGroup> = {
  financial_kpi: 'overview',
  profit_loss: 'overview',
  purchases_expenses: 'daily_ops',
  staff_payroll: 'daily_ops',
  banking_cash: 'treasury',
  bank_statement: 'treasury',
  cheques_management: 'treasury',
  parties_report: 'treasury',
  warehouses_inventory: 'inventory',
  production_recipes: 'inventory',
  transfers: 'inventory',
  stock_kardex: 'inventory',
  financial_statements: 'formal_ledgers',
  journal_entries: 'formal_ledgers',
  general_ledger: 'formal_ledgers',
  chart_of_accounts: 'formal_ledgers',
  fiscal_years: 'formal_ledgers',
};

type DatePreset = 'fiscal_year' | 'today' | 'yesterday' | 'this_week' | 'this_month' | 'custom';

export default function AccountingScreen() {
  const { can } = useAuth();
  const { fiscalYears, activeFiscalYear, isClosedYear } = useFiscalYear();
  const [activeSubTab, setActiveSubTab] = useState<AccountingSubTab>('financial_kpi');
  const [activeCategory, setActiveCategory] = useState<AccountingCategoryGroup>('overview');
  const [showAllSubTabs, setShowAllSubTabs] = useState<boolean>(false);
  const accountingRootRef = useRef<HTMLDivElement>(null);
  const [showKeyboardHelp, setShowKeyboardHelp] = useState(false);
  const [accountingActionError, setAccountingActionError] = useState<string | null>(null);
  const [isBeginnerGuideOpen, setIsBeginnerGuideOpen] = useState<boolean>(false);
  const [showStepTracker, setShowStepTracker] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return localStorage.getItem('arka_show_accounting_steps') === 'true';
  });

  const handleToggleStepTracker = (next: boolean) => {
    setShowStepTracker(next);
    try {
      localStorage.setItem('arka_show_accounting_steps', next ? 'true' : 'false');
    } catch {
      // ignore storage errors
    }
  };

  // Enable standard Enter -> next field, Shift+Enter -> prev, Ctrl+Enter -> save, Esc -> close across Accounting
  useWorkspaceFormKeyboardNav(true, accountingRootRef);

  // Sync category whenever activeSubTab changes
  useEffect(() => {
    const mappedCat = SUB_TAB_TO_CATEGORY[activeSubTab];
    if (mappedCat && mappedCat !== activeCategory) {
      setActiveCategory(mappedCat);
    }
  }, [activeSubTab]);

  // Trigger historical journal entries sync once on mount
  useEffect(() => {
    syncHistoricalJournalEntries().catch(err => {
      console.warn('Sync historical journal entries caught:', err);
    });
  }, []);

  // Compute allowed subtabs for current user
  const permittedSubTabs = useMemo(() => {
    const list: AccountingSubTab[] = [];
    if (can('financial_kpi_view') || can('profit_loss_view')) list.push('financial_kpi');
    if (can('financial_statements_view') || can('profit_loss_view')) list.push('financial_statements');
    if (can('journal_entries_manage')) list.push('journal_entries');
    if (can('general_ledger_view')) list.push('general_ledger');
    if (can('chart_of_accounts_manage')) list.push('chart_of_accounts');
    if (can('banking_manage')) list.push('banking_cash');
    if (can('cheques_manage')) list.push('cheques_management');
    if (can('bank_statement_view')) list.push('bank_statement');
    if (can('parties_report_view')) list.push('parties_report');
    if (can('stock_view')) list.push('warehouses_inventory');
    if (can('stock_transfer')) list.push('transfers');
    if (can('recipe_view')) list.push('production_recipes');
    if (can('purchase_create') || can('expense_create') || can('purchase_edit')) list.push('purchases_expenses');
    if (can('stock_kardex')) list.push('stock_kardex');
    if (can('profit_loss_view')) list.push('profit_loss');
    if (can('payroll_manage')) list.push('staff_payroll');
    if (can('fiscal_year_manage')) list.push('fiscal_years');
    return list;
  }, [can]);

  // Ensure activeSubTab is always permitted
  React.useEffect(() => {
    if (permittedSubTabs.length > 0 && !permittedSubTabs.includes(activeSubTab)) {
      setActiveSubTab(permittedSubTabs[0]);
    }
  }, [permittedSubTabs, activeSubTab]);

  // Accounting keyboard shortcuts (when no modal is open)
  useEffect(() => {
    const onAccountingKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (findTopmostModalOverlay()) return;

      // Alt+1..5 switches the 5 main Accounting Categories cleanly
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        const catMap: Record<string, { cat: AccountingCategoryGroup; defaultTab: AccountingSubTab }> = {
          '1': { cat: 'overview', defaultTab: 'financial_kpi' },
          '2': { cat: 'daily_ops', defaultTab: 'purchases_expenses' },
          '3': { cat: 'treasury', defaultTab: 'banking_cash' },
          '4': { cat: 'inventory', defaultTab: 'warehouses_inventory' },
          '5': { cat: 'formal_ledgers', defaultTab: 'financial_statements' },
        };
        if (catMap[e.key]) {
          e.preventDefault();
          const target = catMap[e.key];
          setActiveCategory(target.cat);
          setActiveSubTab(target.defaultTab);
          return;
        }
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          if (permittedSubTabs.length > 1) {
            e.preventDefault();
            const curIdx = permittedSubTabs.indexOf(activeSubTab);
            const delta = e.key === 'ArrowLeft' ? 1 : -1;
            const nextIdx = (curIdx + delta + permittedSubTabs.length) % permittedSubTabs.length;
            setActiveSubTab(permittedSubTabs[nextIdx]);
          }
          return;
        }
      }

      // F2 or '/' focuses search box inside active Accounting tab
      if (e.key === 'F2' || (e.key === '/' && !isTypingTarget(e.target))) {
        const root = accountingRootRef.current;
        const searchInput = root?.querySelector<HTMLInputElement>(
          'input[type="search"], input[placeholder*="جستجو"]'
        );
        if (searchInput) {
          e.preventDefault();
          searchInput.focus();
          searchInput.select();
        }
      }
    };

    window.addEventListener('keydown', onAccountingKeyDown);
    return () => window.removeEventListener('keydown', onAccountingKeyDown);
  }, [activeSubTab, permittedSubTabs]);

  // Queries from Dexie
  const expenses = useLiveQuery(() => db.expenses.toArray()) || [];
  const employees = useLiveQuery(() => db.employees.toArray()) || [];
  const salaryPayments = useLiveQuery(() => db.salaryPayments.toArray()) || [];
  const orders = useLiveQuery(() => db.orders.toArray()) || [];
  const warehouses = useLiveQuery(() => db.warehouses.toArray()) || [];
  const rawMaterials = useLiveQuery(() => db.rawMaterials.toArray()) || [];
  const warehouseTransfers = useLiveQuery(() => db.warehouseTransfers.toArray()) || [];
  const recipes = useLiveQuery(() => db.recipes.toArray()) || [];
  const menuItems = useLiveQuery(() => db.menuItems.toArray()) || [];
  const warehouseStocks = useLiveQuery(() => db.warehouseStocks.toArray()) || [];
  const bankAccounts = useLiveQuery(() => db.bankAccounts.toArray()) || [];
  const cashBoxes = useLiveQuery(() => db.cashBoxes.toArray()) || [];
  const cheques = useLiveQuery(() => db.cheques.toArray()) || [];
  const chequeBooks = useLiveQuery(() => db.chequeBooks.toArray()) || [];

  // Banking & Cheque Modals state
  const [statementInitialFilter, setStatementInitialFilter] = useState<string>('all');
  const [isBankModalOpen, setIsBankModalOpen] = useState(false);
  const [isCashModalOpen, setIsCashModalOpen] = useState(false);
  const [isChequeModalOpen, setIsChequeModalOpen] = useState(false);
  const [chequeModalDefaultType, setChequeModalDefaultType] = useState<'received' | 'paid'>('received');
  const [isChequeBookModalOpen, setIsChequeBookModalOpen] = useState(false);

  // Modals state
  const [isPurchaseModalOpen, setIsPurchaseModalOpen] = useState(false);
  const [editingExpense, setEditingExpense] = useState<Expense | null>(null);
  const [purchaseDefaultType, setPurchaseDefaultType] = useState<'material' | 'general_expense'>('material');

  const [isEmployeeModalOpen, setIsEmployeeModalOpen] = useState(false);
  const [editingEmployee, setEditingEmployee] = useState<Employee | null>(null);

  const [isSalaryModalOpen, setIsSalaryModalOpen] = useState(false);
  const [selectedEmpForSalary, setSelectedEmpForSalary] = useState<number | undefined>(undefined);

  // Warehouse & Inventory Modals state
  const [isWarehouseModalOpen, setIsWarehouseModalOpen] = useState(false);
  const [editingWarehouse, setEditingWarehouse] = useState<Warehouse | null>(null);

  const [isMaterialModalOpen, setIsMaterialModalOpen] = useState(false);
  const [editingMaterial, setEditingMaterial] = useState<RawMaterial | null>(null);

  const [isTransferModalOpen, setIsTransferModalOpen] = useState(false);
  const [isTransferReceiptOpen, setIsTransferReceiptOpen] = useState(false);
  const [selectedTransferForReceipt, setSelectedTransferForReceipt] = useState<WarehouseTransfer | null>(null);

  const [isRecipeModalOpen, setIsRecipeModalOpen] = useState(false);
  const [editingRecipe, setEditingRecipe] = useState<Recipe | null>(null);
  const [recipeTargetMenuItemId, setRecipeTargetMenuItemId] = useState<number | null>(null);

  const [isStockAdjustModalOpen, setIsStockAdjustModalOpen] = useState(false);
  const [adjustWhId, setAdjustWhId] = useState<number | undefined>(undefined);
  const [adjustMatId, setAdjustMatId] = useState<number | undefined>(undefined);

  const [kardexMaterialId, setKardexMaterialId] = useState<number | undefined>(undefined);

  // Filters & Pagination for Purchases & Expenses / Payroll
  const [expenseTypeFilter, setExpenseTypeFilter] = useState<'all' | 'material' | 'general_expense' | 'pending'>('all');
  const [expenseSearchQuery, setExpenseSearchQuery] = useState('');
  const [expensePage, setExpensePage] = useState(1);
  const [expensePageSize, setExpensePageSize] = useState(25);
  const [salaryPage, setSalaryPage] = useState(1);
  const [salaryPageSize, setSalaryPageSize] = useState(25);
  const expenseTableRef = useRef<HTMLDivElement>(null);
  const salaryTableRef = useRef<HTMLDivElement>(null);

  // Date Filters for Profit & Loss / General Reports
  const [datePreset, setDatePreset] = useState<DatePreset>('fiscal_year');
  const [customRange, setCustomRange] = useState<DateObject[]>([
    new DateObject({ calendar: persian }).subtract(30, "days"),
    new DateObject({ calendar: persian })
  ]);

  // Scoped datasets for the active fiscal year
  const fyOrders = useMemo(
    () => orders.filter(o => isDateInFiscalYear(o.createdAt, activeFiscalYear, fiscalYears)),
    [orders, activeFiscalYear, fiscalYears]
  );
  const fyExpenses = useMemo(
    () => expenses.filter(e => isDateInFiscalYear(e.date, activeFiscalYear, fiscalYears)),
    [expenses, activeFiscalYear, fiscalYears]
  );
  const fySalaries = useMemo(
    () => salaryPayments.filter(s => isDateInFiscalYear(s.paymentDate, activeFiscalYear, fiscalYears)),
    [salaryPayments, activeFiscalYear, fiscalYears]
  );
  const fyCheques = useMemo(
    () => cheques.filter(ch => doesChequeBelongToFiscalYear(ch, activeFiscalYear, fiscalYears)),
    [cheques, activeFiscalYear, fiscalYears]
  );

  useEffect(() => {
    setExpensePage(1);
  }, [expenseTypeFilter, expenseSearchQuery, activeFiscalYear?.id]);

  useEffect(() => {
    setSalaryPage(1);
  }, [activeFiscalYear?.id]);

  // Sync datePreset cleanly when switching to another fiscal year (e.g. 1404 vs 1405)
  useEffect(() => {
    if (!activeFiscalYear) return;
    if (!isDateInFiscalYear(new Date(), activeFiscalYear, fiscalYears) || activeFiscalYear.status === 'closed') {
      setDatePreset('fiscal_year');
    }
  }, [activeFiscalYear?.id]);

  // Guard helper for closed-year UI mutations
  const guardClosedYearMutation = (actionLabel: string): boolean => {
    setAccountingActionError(null);
    if (isClosedYear && activeFiscalYear) {
      setAccountingActionError(
        `امکان ${actionLabel} در «${activeFiscalYear.title}» وجود ندارد؛ این سال مالی بسته شده است. برای ثبت عملیات جدید به سال مالی باز سوییچ کنید.`
      );
      return false;
    }
    return true;
  };

  // Compute active date interval
  const { startDate, endDate } = useMemo(() => {
    const now = new Date();
    switch (datePreset) {
      case 'fiscal_year':
        if (activeFiscalYear) {
          return {
            startDate: startOfDay(new Date(activeFiscalYear.startDate)),
            endDate: endOfDay(new Date(activeFiscalYear.endDate))
          };
        }
        return { startDate: startOfMonth(now), endDate: endOfMonth(now) };
      case 'today':
        return { startDate: startOfDay(now), endDate: endOfDay(now) };
      case 'yesterday': {
        const yesterday = subDays(now, 1);
        return { startDate: startOfDay(yesterday), endDate: endOfDay(yesterday) };
      }
      case 'this_week':
        return { startDate: startOfWeek(now), endDate: endOfWeek(now) };
      case 'this_month':
        return { startDate: startOfMonth(now), endDate: endOfMonth(now) };
      case 'custom':
        if (customRange.length === 2 && customRange[0] && customRange[1]) {
          return {
            startDate: startOfDay(customRange[0].toDate()),
            endDate: endOfDay(customRange[1].toDate())
          };
        }
        return { startDate: new Date(0), endDate: new Date() };
      default:
        return { startDate: startOfMonth(now), endDate: endOfMonth(now) };
    }
  }, [datePreset, customRange, activeFiscalYear]);

  // Filtered dataset within active date interval (and fiscal year)
  const periodOrders = useMemo(() => {
    if (datePreset === 'fiscal_year') return fyOrders.filter(o => o.status === 'paid');
    return fyOrders.filter(o => {
      if (o.status !== 'paid') return false;
      return isWithinInterval(new Date(o.createdAt), { start: startDate, end: endDate });
    });
  }, [fyOrders, datePreset, startDate, endDate]);

  const periodExpenses = useMemo(() => {
    if (datePreset === 'fiscal_year') return fyExpenses;
    return fyExpenses.filter(e => {
      return isWithinInterval(new Date(e.date), { start: startDate, end: endDate });
    });
  }, [fyExpenses, datePreset, startDate, endDate]);

  const periodSalaries = useMemo(() => {
    if (datePreset === 'fiscal_year') return fySalaries;
    return fySalaries.filter(s => {
      return isWithinInterval(new Date(s.paymentDate), { start: startDate, end: endDate });
    });
  }, [fySalaries, datePreset, startDate, endDate]);

  // Standardized Financial Metrics calculation via central service
  const pnlMetrics = useMemo(() => {
    return calculateFinancialMetrics({
      orders: periodOrders,
      expenses: periodExpenses,
      salaries: periodSalaries,
      recipes,
      rawMaterials,
      warehouseStocks,
      menuItems,
    });
  }, [periodOrders, periodExpenses, periodSalaries, recipes, rawMaterials, warehouseStocks, menuItems]);

  // Unsettled debts (payables) in active fiscal year
  const totalPendingPayables = useMemo(() => {
    return fyExpenses.filter(e => e.status === 'pending').reduce((sum, e) => sum + e.amount, 0);
  }, [fyExpenses]);

  // Filtered expenses list for Table view
  const displayExpenses = useMemo(() => {
    return fyExpenses.filter(e => {
      // Type filter
      if (expenseTypeFilter === 'material' && e.type !== 'material') return false;
      if (expenseTypeFilter === 'general_expense' && e.type !== 'general_expense') return false;
      if (expenseTypeFilter === 'pending' && e.status !== 'pending') return false;

      // Search query
      if (expenseSearchQuery.trim()) {
        const q = expenseSearchQuery.trim().toLowerCase();
        const matchesTitle = e.title.toLowerCase().includes(q);
        const matchesSupplier = e.supplierOrPerson?.toLowerCase().includes(q);
        const matchesCat = e.category.toLowerCase().includes(q);
        const matchesInv = e.invoiceNumber?.toLowerCase().includes(q);
        return matchesTitle || matchesSupplier || matchesCat || matchesInv;
      }
      return true;
    }).sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  }, [fyExpenses, expenseTypeFilter, expenseSearchQuery]);

  const { paginated: paginatedExpenses, safePage: safeExpensePage } = useMemo(
    () => paginateItems(displayExpenses, expensePage, expensePageSize),
    [displayExpenses, expensePage, expensePageSize]
  );

  // Parties & Suppliers aggregated stats
  const suppliersStats = useMemo(() => {
    const map = new Map<string, { totalPurchases: number; paidAmount: number; pendingAmount: number; count: number }>();
    fyExpenses.forEach(e => {
      const name = e.supplierOrPerson?.trim() || 'فروشنده عمومی';
      if (!map.has(name)) {
        map.set(name, { totalPurchases: 0, paidAmount: 0, pendingAmount: 0, count: 0 });
      }
      const data = map.get(name)!;
      data.totalPurchases += e.amount;
      data.count += 1;
      if (e.status === 'paid') {
        data.paidAmount += e.amount;
      } else {
        data.pendingAmount += e.amount;
      }
    });
    return Array.from(map.entries()).map(([name, data]) => ({ name, ...data })).sort((a, b) => b.totalPurchases - a.totalPurchases);
  }, [fyExpenses]);

  // Staff summary aggregated stats
  const staffPayrollStats = useMemo(() => {
    const map = new Map<number, { totalPaid: number; count: number; lastDate?: Date }>();
    fySalaries.forEach(s => {
      if (!map.has(s.employeeId)) {
        map.set(s.employeeId, { totalPaid: 0, count: 0 });
      }
      const item = map.get(s.employeeId)!;
      item.totalPaid += s.totalPaid;
      item.count += 1;
      if (!item.lastDate || new Date(s.paymentDate) > new Date(item.lastDate)) {
        item.lastDate = s.paymentDate;
      }
    });
    return map;
  }, [fySalaries]);

  // Actions for Expenses
  const handleDeleteExpense = async (id?: number) => {
    if (!id) return;
    setAccountingActionError(null);
    const existingExp = await db.expenses.get(id);
    try {
      if (existingExp) {
        await assertFiscalYearOpenForDate(existingExp.date, 'حذف فاکتور خرید/هزینه');
      }
      if (window.confirm('آیا از حذف این فاکتور / هزینه اطمینان دارید؟ (موجودی انبار، تراکنش بانکی/صندوق و سند حسابداری مرتبط نیز برگشت داده خواهد شد)')) {
        if (existingExp) {
          await reversePurchaseStockForExpense(existingExp);
        }
        await reverseExpensePayment(id);
        await deleteExpenseJournalEntry(id);
        await db.expenses.delete(id);
      }
    } catch (err: any) {
      setAccountingActionError(err?.message || 'خطا در حذف فاکتور.');
    }
  };

  const handleToggleExpenseStatus = async (expense: Expense) => {
    if (!expense.id) return;
    setAccountingActionError(null);
    try {
      await assertFiscalYearOpenForDate(expense.date, 'تغییر وضعیت تسویه فاکتور');
      const newStatus: 'paid' | 'pending' = expense.status === 'paid' ? 'pending' : 'paid';
      await reverseExpensePayment(expense.id);
      await db.expenses.update(expense.id, { status: newStatus });
      const updatedExpense: Expense = { ...expense, status: newStatus };
      if (newStatus === 'paid') {
        await processExpensePayment(updatedExpense);
      }
      await recordExpenseJournalEntry(updatedExpense);
    } catch (err: any) {
      setAccountingActionError(err?.message || 'خطا در تغییر وضعیت فاکتور.');
    }
  };

  // Actions for Employees
  const handleDeleteEmployee = async (id?: number) => {
    if (!id) return;
    if (window.confirm('آیا از حذف این کارمند اطمینان دارید؟')) {
      await db.employees.delete(id);
    }
  };

  // Actions for Salary Payments
  const handleDeleteSalaryPayment = async (id?: number) => {
    if (!id) return;
    setAccountingActionError(null);
    try {
      const existingSalary = await db.salaryPayments.get(id);
      if (existingSalary) {
        await assertFiscalYearOpenForDate(existingSalary.paymentDate, 'حذف فیش پرداختی حقوق');
      }
      if (window.confirm('آیا از حذف این فیش پرداختی حقوق اطمینان دارید؟ (مبلغ به حساب بانک/صندوق بازگردانده شده و سند حسابداری آن حذف می‌گردد)')) {
        await reverseSalaryPayment(id);
        await deleteSalaryJournalEntry(id);
        await db.salaryPayments.delete(id);
      }
    } catch (err: any) {
      setAccountingActionError(err?.message || 'خطا در حذف فیش حقوقی.');
    }
  };

  const handlePrint = async () => {
    const settings = await db.settings.toCollection().first();
    const periodLabel =
      datePreset === 'fiscal_year' ? (activeFiscalYear?.title || 'کل سال مالی') :
      datePreset === 'today' ? 'امروز' :
      datePreset === 'yesterday' ? 'دیروز' :
      datePreset === 'this_week' ? 'این هفته' :
      datePreset === 'this_month' ? 'این ماه' : 'بازه انتخابی';
    const rangeText = `${format(startDate, 'yyyy/MM/dd')} تا ${format(endDate, 'yyyy/MM/dd')}`;
    const totalIndirect = pnlMetrics.laborCosts + pnlMetrics.operatingExpenses;
    const netSaleBase = pnlMetrics.netSales > 0 ? pnlMetrics.netSales : 0;

    printReportPDF(
      'صورت سود و زیان دوره مالی (P&L)',
      `بازه گزارش: ${rangeText} (${periodLabel}) | واحد پول: ${getCurrencyLabel()}`,
      [
        { label: 'درآمد خالص فروش', value: formatCurrency(pnlMetrics.netSales) },
        { label: 'بهای تمام‌شده (COGS)', value: formatCurrency(pnlMetrics.cogs) },
        { label: 'جمع حقوق و هزینه‌های جاری', value: formatCurrency(totalIndirect) },
        {
          label: pnlMetrics.netProfit >= 0 ? 'سود خالص دوره' : 'زیان خالص دوره',
          value: formatCurrency(Math.abs(pnlMetrics.netProfit)),
        },
      ],
      [
        {
          title: 'ریز محاسبات و تفکیک جریان مالی دوره',
          headers: ['ردیف', 'شرح سرفصل مالی', 'توضیحات محاسباتی', 'مبلغ', 'سهم از فروش'],
          rows: [
            [
              '۱',
              'کل درآمد خالص فروش (صندوق و سفارشات)',
              'مجموع فروش فاکتورهای تسویه‌شده پس از کسر تخفیفات',
              formatCurrency(pnlMetrics.netSales),
              '۱۰۰٪',
            ],
            [
              '۲',
              'کسر می‌شود: بهای تمام‌شده مواد مصرفی (COGS)',
              'محاسبه بر اساس رسپی و مصرف واقعی کالاهای فروش‌رفته',
              `- ${formatCurrency(pnlMetrics.cogs)}`,
              `${pnlMetrics.foodCostPercentage.toFixed(1)}٪`,
            ],
            [
              '۳',
              '= سود ناخالص دوره (Gross Profit)',
              'فروش خالص منهای بهای تمام‌شده مواد مصرفی',
              formatCurrency(pnlMetrics.grossProfit),
              `${pnlMetrics.grossMarginPercentage.toFixed(1)}٪`,
            ],
            [
              '۴',
              'کسر می‌شود: حقوق و دستمزد پرسنل',
              'مجموع حقوق و پرداختی‌های پرسنل در این بازه',
              `- ${formatCurrency(pnlMetrics.laborCosts)}`,
              netSaleBase > 0 ? `${((pnlMetrics.laborCosts / netSaleBase) * 100).toFixed(1)}٪` : '۰.۰٪',
            ],
            [
              '۵',
              'کسر می‌شود: سایر هزینه‌های جاری و اداری',
              'اجاره‌بها، قبوض، تبلیغات، تعمیرات و هزینه‌های عملیاتی',
              `- ${formatCurrency(pnlMetrics.operatingExpenses)}`,
              netSaleBase > 0 ? `${((pnlMetrics.operatingExpenses / netSaleBase) * 100).toFixed(1)}٪` : '۰.۰٪',
            ],
            [
              '۶',
              pnlMetrics.netProfit >= 0 ? '= سود خالص نهایی دوره' : '= زیان خالص نهایی دوره',
              'درآمد خالص فروش منهای بهای تمام‌شده، حقوق و هزینه‌ها',
              formatCurrency(pnlMetrics.netProfit),
              `${pnlMetrics.netProfitMarginPercentage.toFixed(1)}٪`,
            ],
          ],
        },
        {
          title: 'شاخص‌های تکمیلی فروش و گردش خرید انبار',
          headers: ['شاخص مالی / عملیاتی', 'مقدار'],
          rows: [
            ['تعداد فاکتورهای فروش تسویه‌شده در دوره', `${pnlMetrics.totalInvoices} فاکتور`],
            ['میانگین مبلغ هر فاکتور (AOV)', formatCurrency(pnlMetrics.avgInvoiceValue)],
            ['جمع کل خریدهای انبار در دوره (تأمین دارایی)', formatCurrency(pnlMetrics.totalPurchases)],
            ['مانده بدهی‌های پرداخت‌نشده کل سیستم', formatCurrency(totalPendingPayables)],
          ],
        },
      ],
      settings?.restaurantName,
      {
        orientation: 'portrait',
        reportTypeLabel: 'گزارش رسمی صورت سود و زیان',
        metaLines: [`دوره: ${periodLabel}`, `از تاریخ: ${format(startDate, 'yyyy/MM/dd')}`, `تا تاریخ: ${format(endDate, 'yyyy/MM/dd')}`],
        footerNote: 'خریدهای مواد اولیه تا پیش از مصرف در تولید به عنوان دارایی انبار محاسبه شده و تنها بهای مصرفی (COGS) در سود و زیان کسر گردیده است.',
      }
    );
  };

  return (
    <div ref={accountingRootRef} data-kbd-scope="true" className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden p-2.5 sm:p-5 lg:p-6 pb-24 md:pb-8 bg-[#F5F5F7]" dir="rtl">
      <div className="w-full max-w-[1680px] mx-auto space-y-3 sm:space-y-4">

        {/* Top Header - Calm, Structured & Uncluttered (Desktop + Mobile) */}
        <div className="bg-white p-3 sm:p-5 rounded-2xl border border-slate-200/80 shadow-[0_1px_3px_rgba(15,23,42,0.04)] space-y-3">
          {/* Row 1: Title + Utility Controls */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5 md:gap-4">
            <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
              <div className="w-9 h-9 sm:w-11 sm:h-11 rounded-xl bg-slate-900 text-white flex items-center justify-center shrink-0">
                <Calculator size={18} className="sm:w-5 sm:h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h1 className="text-base sm:text-xl font-bold text-slate-900 tracking-tight truncate">
                  حسابداری، خزانه‌داری و انبار
                </h1>
                <p className="hidden sm:block text-xs text-slate-500 mt-0.5 truncate">
                  ثبت ساده خرید، هزینه، بانک و انبار با صدور خودکار دفاتر مالی و گزارش سود خالص
                </p>
              </div>
            </div>

            {/* Utility Controls: Guide Toggle Switch + Glossary + Keyboard + Fiscal Year */}
            <div className="flex flex-nowrap sm:flex-wrap items-center gap-1.5 sm:gap-2 overflow-x-auto sm:overflow-visible scrollbar-none pb-0.5 sm:pb-0 shrink-0">
              <label
                className="shrink-0 whitespace-nowrap flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-slate-50 border border-slate-200/80 text-[11px] sm:text-xs font-semibold text-slate-700 cursor-pointer select-none hover:bg-slate-100/80 transition-colors"
                title="نمایش یا مخفی‌سازی مسیر گام‌به‌گام و راهنمای متنی بالای هر بخش"
              >
                <span>گام‌های راهنما</span>
                <AppleSwitch
                  checked={showStepTracker}
                  onChange={handleToggleStepTracker}
                  size="sm"
                />
              </label>

              <button
                type="button"
                onClick={() => setIsBeginnerGuideOpen(true)}
                className="shrink-0 whitespace-nowrap py-1.5 px-2.5 rounded-xl bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200/80 text-[11px] sm:text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <HelpCircle size={13} className="text-[#007AFF] shrink-0" />
                <span>فرهنگ لغت</span>
              </button>

              {can('fiscal_year_manage') && (
                <button
                  type="button"
                  onClick={() => {
                    setActiveCategory('formal_ledgers');
                    setActiveSubTab('fiscal_years');
                  }}
                  className={`shrink-0 whitespace-nowrap py-1.5 px-2.5 rounded-xl text-[11px] sm:text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer border ${
                    activeSubTab === 'fiscal_years'
                      ? 'bg-slate-900 text-white border-slate-900'
                      : isClosedYear
                      ? 'bg-amber-50 hover:bg-amber-100 text-amber-800 border-amber-300'
                      : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-200/80'
                  }`}
                  title="مدیریت، سوییچ و بستن سال مالی"
                >
                  <Calendar size={13} className="shrink-0" />
                  <span className="tabular-nums">{activeFiscalYear ? activeFiscalYear.title : 'سال مالی'}</span>
                </button>
              )}

              <div className="relative shrink-0 hidden md:block">
                <button
                  type="button"
                  onClick={() => setShowKeyboardHelp((prev) => !prev)}
                  className="py-1.5 px-2.5 rounded-xl bg-slate-50 hover:bg-slate-100 text-slate-600 border border-slate-200/80 text-xs font-semibold flex items-center gap-1 transition-colors cursor-pointer"
                  title="میانبرهای کیبورد حسابداری"
                >
                  <Keyboard size={13} />
                  <span>کیبورد</span>
                </button>
                {showKeyboardHelp && (
                  <div className="absolute left-0 mt-2 w-72 bg-white border border-slate-200 rounded-2xl shadow-xl p-3.5 z-50 text-xs space-y-1.5 animate-in fade-in">
                    <div className="font-bold text-slate-800 pb-1.5 border-b border-slate-100 flex items-center justify-between">
                      <span>میانبرهای کیبورد حسابداری</span>
                      <button type="button" onClick={() => setShowKeyboardHelp(false)} className="text-slate-400 hover:text-slate-700 cursor-pointer">×</button>
                    </div>
                    <div className="flex justify-between"><span className="text-slate-600">فیلد بعدی / قبلی در فرم‌ها:</span><kbd className="font-mono bg-slate-100 px-1.5 rounded">Enter / Shift+Enter</kbd></div>
                    <div className="flex justify-between"><span className="text-slate-600">ثبت و ذخیره فرم:</span><kbd className="font-mono bg-slate-100 px-1.5 rounded">Ctrl + Enter</kbd></div>
                    <div className="flex justify-between"><span className="text-slate-600">تغییر ۵ دسته اصلی:</span><kbd className="font-mono bg-slate-100 px-1.5 rounded">Alt + 1..5</kbd></div>
                    <div className="flex justify-between"><span className="text-slate-600">جابجایی بین تب‌ها:</span><kbd className="font-mono bg-slate-100 px-1.5 rounded">Alt + ← / →</kbd></div>
                    <div className="flex justify-between"><span className="text-slate-600">جستجوی سریع:</span><kbd className="font-mono bg-slate-100 px-1.5 rounded">F2 یا /</kbd></div>
                    <div className="flex justify-between"><span className="text-slate-600">بستن پنجره‌ها:</span><kbd className="font-mono bg-slate-100 px-1.5 rounded">Esc</kbd></div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Row 2: Calm, Prioritized Quick Actions Strip */}
          <div className="pt-2.5 border-t border-slate-100 flex flex-nowrap sm:flex-wrap items-center gap-1.5 sm:gap-2 overflow-x-auto sm:overflow-visible scrollbar-none pb-0.5 sm:pb-0 [&>button]:shrink-0 [&>button]:whitespace-nowrap">
            {can('purchase_create') && (
              <button
                onClick={() => {
                  if (!guardClosedYearMutation('ثبت خرید انبار')) return;
                  setEditingExpense(null);
                  setPurchaseDefaultType('material');
                  setIsPurchaseModalOpen(true);
                }}
                className="py-2 px-3.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-semibold text-xs flex items-center gap-1.5 transition-all cursor-pointer active:scale-[0.98]"
              >
                <ShoppingBag size={14} />
                <span>ثبت خرید انبار</span>
              </button>
            )}

            {can('expense_create') && (
              <button
                onClick={() => {
                  if (!guardClosedYearMutation('ثبت هزینه جاری')) return;
                  setEditingExpense(null);
                  setPurchaseDefaultType('general_expense');
                  setIsPurchaseModalOpen(true);
                }}
                className="py-2 px-3.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-semibold text-xs flex items-center gap-1.5 transition-all cursor-pointer active:scale-[0.98]"
              >
                <Receipt size={14} />
                <span>ثبت هزینه جاری</span>
              </button>
            )}

            {can('banking_manage') && (
              <button
                onClick={() => setIsBankModalOpen(true)}
                className="py-2 px-3 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-slate-800 border border-slate-200/70 font-semibold text-xs flex items-center gap-1.5 transition-all cursor-pointer active:scale-[0.98]"
              >
                <Building2 size={14} className="text-slate-600" />
                <span>بانک و کارتخوان</span>
              </button>
            )}

            {can('cheques_manage') && (
              <>
                <button
                  onClick={() => {
                    if (!guardClosedYearMutation('ثبت یا صدور چک')) return;
                    setChequeModalDefaultType('paid');
                    setIsChequeModalOpen(true);
                  }}
                  className="py-2 px-3 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-slate-800 border border-slate-200/70 font-semibold text-xs flex items-center gap-1.5 transition-all cursor-pointer active:scale-[0.98]"
                >
                  <FileText size={14} className="text-slate-600" />
                  <span>ثبت چک</span>
                </button>

                <button
                  onClick={() => setIsChequeBookModalOpen(true)}
                  className="py-2 px-3 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-slate-800 border border-slate-200/70 font-semibold text-xs flex items-center gap-1.5 transition-all cursor-pointer active:scale-[0.98]"
                >
                  <BookOpen size={14} className="text-slate-600" />
                  <span>دسته‌چک</span>
                </button>
              </>
            )}

            {can('stock_transfer') && (
              <button
                onClick={() => {
                  if (!guardClosedYearMutation('حواله بین انبار')) return;
                  setIsTransferModalOpen(true);
                }}
                className="py-2 px-3 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-slate-800 border border-slate-200/70 font-semibold text-xs flex items-center gap-1.5 transition-all cursor-pointer active:scale-[0.98]"
              >
                <ArrowLeftRight size={14} className="text-slate-600" />
                <span>حواله انبار</span>
              </button>
            )}

            {can('recipe_manage') && (
              <button
                onClick={() => {
                  setEditingRecipe(null);
                  setRecipeTargetMenuItemId(null);
                  setIsRecipeModalOpen(true);
                }}
                className="py-2 px-3 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-slate-800 border border-slate-200/70 font-semibold text-xs flex items-center gap-1.5 transition-all cursor-pointer active:scale-[0.98]"
              >
                <Utensils size={14} className="text-slate-600" />
                <span>فرمول غذا</span>
              </button>
            )}

            {can('payroll_manage') && (
              <button
                onClick={() => {
                  if (!guardClosedYearMutation('پرداخت حقوق')) return;
                  setSelectedEmpForSalary(undefined);
                  setIsSalaryModalOpen(true);
                }}
                className="py-2 px-3 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-slate-800 border border-slate-200/70 font-semibold text-xs flex items-center gap-1.5 transition-all cursor-pointer active:scale-[0.98]"
              >
                <DollarSign size={14} className="text-slate-600" />
                <span>پرداخت حقوق</span>
              </button>
            )}
          </div>

          {accountingActionError && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <Lock size={14} className="text-rose-600 shrink-0" />
                <span className="truncate">{accountingActionError}</span>
              </div>
              <button
                type="button"
                onClick={() => setAccountingActionError(null)}
                className="text-rose-500 hover:text-rose-800 font-bold px-2 cursor-pointer shrink-0"
              >
                ×
              </button>
            </div>
          )}

          {/* Optional 5-Step Onboarding Bar (Toggleable via header switch) */}
          {showStepTracker && (
            <div className="pt-3 border-t border-slate-100 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs text-slate-700">
                  <span className="font-bold text-slate-900">مسیر ۵ مرحله‌ای شروع کار</span>
                  <span aria-hidden="true" className="text-slate-300">·</span>
                  <span className="text-slate-500 tabular-nums">
                    {[
                      bankAccounts.length + cashBoxes.length > 0,
                      rawMaterials.length > 0,
                      recipes.length > 0,
                      fyExpenses.length > 0,
                      true,
                    ].filter(Boolean).length} از ۵ تکمیل
                  </span>
                </div>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setIsBeginnerGuideOpen(true)}
                    className="text-xs font-semibold text-[#007AFF] hover:underline cursor-pointer whitespace-nowrap"
                  >
                    توضیح هر مرحله
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleStepTracker(false)}
                    className="text-xs font-semibold text-slate-500 hover:text-slate-800 cursor-pointer whitespace-nowrap"
                  >
                    مخفی کردن ×
                  </button>
                </div>
              </div>

              <div className="flex flex-nowrap overflow-x-auto snap-x snap-mandatory gap-2.5 pb-1 -mx-3 px-3 sm:mx-0 sm:px-0 sm:overflow-visible sm:grid sm:grid-cols-2 lg:grid-cols-5 scrollbar-none">
                {/* Step 1 */}
                <button
                  type="button"
                  onClick={() => setActiveSubTab('banking_cash')}
                  className={`w-[215px] shrink-0 snap-start sm:w-auto p-3 rounded-xl border text-right transition-colors cursor-pointer flex flex-col justify-between ${
                    activeSubTab === 'banking_cash'
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-slate-50 hover:bg-slate-100/80 border-slate-200/80 text-slate-800'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-1 mb-1">
                      <span className="text-xs font-bold">۱. بانک و صندوق</span>
                      {bankAccounts.length + cashBoxes.length > 0 ? (
                        <CheckCircle2 size={14} className={activeSubTab === 'banking_cash' ? 'text-emerald-400 shrink-0' : 'text-emerald-600 shrink-0'} />
                      ) : (
                        <span className={`text-[10px] font-medium ${activeSubTab === 'banking_cash' ? 'text-amber-300' : 'text-amber-700'}`}>تعریف نشده</span>
                      )}
                    </div>
                    <p className={`text-[11px] leading-snug ${activeSubTab === 'banking_cash' ? 'text-slate-300' : 'text-slate-500'}`}>
                      معرفی کارتخوان و صندوق نقد
                    </p>
                  </div>
                  <div className={`mt-2 pt-1.5 border-t flex items-center justify-between text-[10px] font-medium tabular-nums ${activeSubTab === 'banking_cash' ? 'border-white/15 text-slate-300' : 'border-slate-200/70 text-slate-500'}`}>
                    <span>{bankAccounts.length + cashBoxes.length} حساب فعال</span>
                    <span>ورود ←</span>
                  </div>
                </button>

                {/* Step 2 */}
                <button
                  type="button"
                  onClick={() => setActiveSubTab('warehouses_inventory')}
                  className={`w-[215px] shrink-0 snap-start sm:w-auto p-3 rounded-xl border text-right transition-colors cursor-pointer flex flex-col justify-between ${
                    activeSubTab === 'warehouses_inventory'
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-slate-50 hover:bg-slate-100/80 border-slate-200/80 text-slate-800'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-1 mb-1">
                      <span className="text-xs font-bold">۲. انبار و کالاها</span>
                      {rawMaterials.length > 0 ? (
                        <CheckCircle2 size={14} className={activeSubTab === 'warehouses_inventory' ? 'text-emerald-400 shrink-0' : 'text-emerald-600 shrink-0'} />
                      ) : (
                        <span className={`text-[10px] font-medium ${activeSubTab === 'warehouses_inventory' ? 'text-amber-300' : 'text-amber-700'}`}>تعریف نشده</span>
                      )}
                    </div>
                    <p className={`text-[11px] leading-snug ${activeSubTab === 'warehouses_inventory' ? 'text-slate-300' : 'text-slate-500'}`}>
                      ثبت مواد اولیه و موجودی اولیه
                    </p>
                  </div>
                  <div className={`mt-2 pt-1.5 border-t flex items-center justify-between text-[10px] font-medium tabular-nums ${activeSubTab === 'warehouses_inventory' ? 'border-white/15 text-slate-300' : 'border-slate-200/70 text-slate-500'}`}>
                    <span>{rawMaterials.length} کالای انبار</span>
                    <span>ورود ←</span>
                  </div>
                </button>

                {/* Step 3 */}
                <button
                  type="button"
                  onClick={() => setActiveSubTab('production_recipes')}
                  className={`w-[215px] shrink-0 snap-start sm:w-auto p-3 rounded-xl border text-right transition-colors cursor-pointer flex flex-col justify-between ${
                    activeSubTab === 'production_recipes'
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-slate-50 hover:bg-slate-100/80 border-slate-200/80 text-slate-800'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-1 mb-1">
                      <span className="text-xs font-bold">۳. فرمول ساخت غذا</span>
                      {recipes.length > 0 ? (
                        <CheckCircle2 size={14} className={activeSubTab === 'production_recipes' ? 'text-emerald-400 shrink-0' : 'text-emerald-600 shrink-0'} />
                      ) : (
                        <span className={`text-[10px] font-medium ${activeSubTab === 'production_recipes' ? 'text-slate-300' : 'text-slate-400'}`}>اختیاری</span>
                      )}
                    </div>
                    <p className={`text-[11px] leading-snug ${activeSubTab === 'production_recipes' ? 'text-slate-300' : 'text-slate-500'}`}>
                      کسر خودکار مواد با هر فروش
                    </p>
                  </div>
                  <div className={`mt-2 pt-1.5 border-t flex items-center justify-between text-[10px] font-medium tabular-nums ${activeSubTab === 'production_recipes' ? 'border-white/15 text-slate-300' : 'border-slate-200/70 text-slate-500'}`}>
                    <span>{recipes.length} فرمول</span>
                    <span>ورود ←</span>
                  </div>
                </button>

                {/* Step 4 */}
                <button
                  type="button"
                  onClick={() => setActiveSubTab('purchases_expenses')}
                  className={`w-[215px] shrink-0 snap-start sm:w-auto p-3 rounded-xl border text-right transition-colors cursor-pointer flex flex-col justify-between ${
                    activeSubTab === 'purchases_expenses'
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-slate-50 hover:bg-slate-100/80 border-slate-200/80 text-slate-800'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-1 mb-1">
                      <span className="text-xs font-bold">۴. خرید و هزینه</span>
                      {fyExpenses.length > 0 ? (
                        <CheckCircle2 size={14} className={activeSubTab === 'purchases_expenses' ? 'text-emerald-400 shrink-0' : 'text-emerald-600 shrink-0'} />
                      ) : (
                        <span className={`text-[10px] font-medium ${activeSubTab === 'purchases_expenses' ? 'text-slate-300' : 'text-slate-400'}`}>روزمره</span>
                      )}
                    </div>
                    <p className={`text-[11px] leading-snug ${activeSubTab === 'purchases_expenses' ? 'text-slate-300' : 'text-slate-500'}`}>
                      ثبت فاکتور خرید و هزینه‌ها
                    </p>
                  </div>
                  <div className={`mt-2 pt-1.5 border-t flex items-center justify-between text-[10px] font-medium tabular-nums ${activeSubTab === 'purchases_expenses' ? 'border-white/15 text-slate-300' : 'border-slate-200/70 text-slate-500'}`}>
                    <span>{fyExpenses.length} فاکتور</span>
                    <span>ورود ←</span>
                  </div>
                </button>

                {/* Step 5 */}
                <button
                  type="button"
                  onClick={() => setActiveSubTab('profit_loss')}
                  className={`w-[215px] shrink-0 snap-start sm:w-auto p-3 rounded-xl border text-right transition-colors cursor-pointer flex flex-col justify-between ${
                    activeSubTab === 'profit_loss' || activeSubTab === 'financial_kpi'
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-slate-50 hover:bg-slate-100/80 border-slate-200/80 text-slate-800'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-1 mb-1">
                      <span className="text-xs font-bold">۵. سود و گزارش</span>
                      <CheckCircle2 size={14} className={activeSubTab === 'profit_loss' || activeSubTab === 'financial_kpi' ? 'text-emerald-400 shrink-0' : 'text-emerald-600 shrink-0'} />
                    </div>
                    <p className={`text-[11px] leading-snug ${activeSubTab === 'profit_loss' || activeSubTab === 'financial_kpi' ? 'text-slate-300' : 'text-slate-500'}`}>
                      سود خالص، ترازنامه و دفاتر
                    </p>
                  </div>
                  <div className={`mt-2 pt-1.5 border-t flex items-center justify-between text-[10px] font-medium ${activeSubTab === 'profit_loss' || activeSubTab === 'financial_kpi' ? 'border-white/15 text-slate-300' : 'border-slate-200/70 text-slate-500'}`}>
                    <span>خودکار</span>
                    <span>مشاهده ←</span>
                  </div>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Cohesive 2-Level Navigation (5 Clear Main Groups + Single-Line Sub-Tabs) */}
        <div className="bg-white p-2.5 sm:p-3.5 rounded-2xl border border-slate-200/80 shadow-[0_1px_3px_rgba(15,23,42,0.04)] space-y-2.5">
          {/* Level 1: 5 Main Categories + Toggle for All Tabs */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2.5 border-b border-slate-100">
            <div className="flex flex-nowrap overflow-x-auto scrollbar-none items-center gap-1 -mx-1 px-1 sm:mx-0 sm:px-0 min-w-0">
              <button
                type="button"
                onClick={() => {
                  setShowAllSubTabs(false);
                  setActiveCategory('overview');
                  if (SUB_TAB_TO_CATEGORY[activeSubTab] !== 'overview') {
                    setActiveSubTab('financial_kpi');
                  }
                }}
                className={`shrink-0 whitespace-nowrap py-2 px-3 rounded-xl text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer ${
                  activeCategory === 'overview' && !showAllSubTabs
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Activity size={14} className="shrink-0" />
                <span>۱. خلاصه و سود</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setShowAllSubTabs(false);
                  setActiveCategory('daily_ops');
                  if (SUB_TAB_TO_CATEGORY[activeSubTab] !== 'daily_ops') {
                    setActiveSubTab('purchases_expenses');
                  }
                }}
                className={`shrink-0 whitespace-nowrap py-2 px-3 rounded-xl text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer ${
                  activeCategory === 'daily_ops' && !showAllSubTabs
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <ShoppingBag size={14} className="shrink-0" />
                <span>۲. خرید و حقوق</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setShowAllSubTabs(false);
                  setActiveCategory('treasury');
                  if (SUB_TAB_TO_CATEGORY[activeSubTab] !== 'treasury') {
                    setActiveSubTab('banking_cash');
                  }
                }}
                className={`shrink-0 whitespace-nowrap py-2 px-3 rounded-xl text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer ${
                  activeCategory === 'treasury' && !showAllSubTabs
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Wallet size={14} className="shrink-0" />
                <span>۳. بانک، چک و اشخاص</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setShowAllSubTabs(false);
                  setActiveCategory('inventory');
                  if (SUB_TAB_TO_CATEGORY[activeSubTab] !== 'inventory') {
                    setActiveSubTab('warehouses_inventory');
                  }
                }}
                className={`shrink-0 whitespace-nowrap py-2 px-3 rounded-xl text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer ${
                  activeCategory === 'inventory' && !showAllSubTabs
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Package size={14} className="shrink-0" />
                <span>۴. انبار و رسپی</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setShowAllSubTabs(false);
                  setActiveCategory('formal_ledgers');
                  if (SUB_TAB_TO_CATEGORY[activeSubTab] !== 'formal_ledgers') {
                    setActiveSubTab('financial_statements');
                  }
                }}
                className={`shrink-0 whitespace-nowrap py-2 px-3 rounded-xl text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer ${
                  activeCategory === 'formal_ledgers' && !showAllSubTabs
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Scale size={14} className="shrink-0" />
                <span>۵. دفاتر رسمی</span>
              </button>
            </div>

            {/* Toggle between Guided Category Mode and All-Tabs View */}
            <button
              type="button"
              onClick={() => setShowAllSubTabs(!showAllSubTabs)}
              className={`py-1.5 px-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 shrink-0 whitespace-nowrap transition-colors cursor-pointer ${
                showAllSubTabs
                  ? 'bg-[#007AFF]/10 border-[#007AFF]/30 text-[#007AFF]'
                  : 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-600'
              }`}
            >
              <LayoutGrid size={13} />
              <span>{showAllSubTabs ? 'نمای دسته‌بندی' : 'همه بخش‌ها'}</span>
            </button>
          </div>

          {/* Level 2: Sub-Tabs (Single-line scrollable on mobile, clean wrap on desktop) */}
          <div className="flex flex-nowrap sm:flex-wrap items-center gap-1.5 overflow-x-auto sm:overflow-visible scrollbar-none pb-0.5 sm:pb-0 [&>button]:shrink-0 [&>button]:whitespace-nowrap">
            {/* Category 1: Overview & Profit */}
            {(showAllSubTabs || activeCategory === 'overview') && (
              <>
                {(can('financial_kpi_view') || can('profit_loss_view')) && (
                  <button
                    onClick={() => setActiveSubTab('financial_kpi')}
                    className={`py-2 px-3 rounded-xl text-xs sm:text-sm font-semibold transition-all flex items-center gap-1.5 cursor-pointer active:scale-95 ${
                      activeSubTab === 'financial_kpi'
                        ? 'bg-[#007AFF] text-white shadow-sm font-bold'
                        : 'bg-slate-100 hover:bg-slate-200/80 text-slate-700'
                    }`}
                  >
                    <Activity size={15} />
                    <span>سلامت مالی</span>
                  </button>
                )}

                {can('profit_loss_view') && (
                  <button
                    onClick={() => setActiveSubTab('profit_loss')}
                    className={`py-2 px-3 rounded-xl text-xs sm:text-sm font-semibold transition-all flex items-center gap-1.5 cursor-pointer active:scale-95 ${
                      activeSubTab === 'profit_loss'
                        ? 'bg-[#007AFF] text-white shadow-sm font-bold'
                        : 'bg-slate-100 hover:bg-slate-200/80 text-slate-700'
                    }`}
                  >
                    <TrendingUp size={15} />
                    <span>سود و زیان</span>
                  </button>
                )}
              </>
            )}

            {/* Category 2: Daily Operations (Purchases, Expenses, Payroll) */}
            {(showAllSubTabs || activeCategory === 'daily_ops') && (
              <>
                {(can('purchase_create') || can('expense_create') || can('purchase_edit')) && (
                  <button
                    onClick={() => setActiveSubTab('purchases_expenses')}
                    className={`py-2 px-3 rounded-xl text-xs sm:text-sm font-semibold transition-all flex items-center gap-1.5 cursor-pointer active:scale-95 ${
                      activeSubTab === 'purchases_expenses'
                        ? 'bg-[#007AFF] text-white shadow-sm font-bold'
                        : 'bg-slate-100 hover:bg-slate-200/80 text-slate-700'
                    }`}
                  >
                    <ShoppingBag size={15} />
                    <span>خرید و هزینه</span>
                    <span className={`text-[11px] font-bold tabular-nums ${activeSubTab === 'purchases_expenses' ? 'text-white/90' : 'text-slate-500'}`}>
                      ({fyExpenses.length})
                    </span>
                  </button>
                )}

                {can('payroll_manage') && (
                  <button
                    onClick={() => setActiveSubTab('staff_payroll')}
                    className={`py-2 px-3 rounded-xl text-xs sm:text-sm font-semibold transition-all flex items-center gap-1.5 cursor-pointer active:scale-95 ${
                      activeSubTab === 'staff_payroll'
                        ? 'bg-[#007AFF] text-white shadow-sm font-bold'
                        : 'bg-slate-100 hover:bg-slate-200/80 text-slate-700'
                    }`}
                  >
                    <UserCheck size={15} />
                    <span>حقوق و دستمزد</span>
                    <span className={`text-[11px] font-bold tabular-nums ${activeSubTab === 'staff_payroll' ? 'text-white/90' : 'text-slate-500'}`}>
                      ({employees.length})
                    </span>
                  </button>
                )}
              </>
            )}

            {/* Category 3: Treasury, Banks, Cheques & Parties */}
            {(showAllSubTabs || activeCategory === 'treasury') && (
              <>
                {can('banking_manage') && (
                  <button
                    onClick={() => setActiveSubTab('banking_cash')}
                    className={`py-2 px-3 rounded-xl text-xs sm:text-sm font-semibold transition-all flex items-center gap-1.5 cursor-pointer active:scale-95 ${
                      activeSubTab === 'banking_cash'
                        ? 'bg-[#007AFF] text-white shadow-sm font-bold'
                        : 'bg-slate-100 hover:bg-slate-200/80 text-slate-700'
                    }`}
                  >
                    <Building2 size={15} />
                    <span>بانک و صندوق</span>
                    <span className={`text-[11px] font-bold tabular-nums ${activeSubTab === 'banking_cash' ? 'text-white/90' : 'text-slate-500'}`}>
                      ({bankAccounts.length + cashBoxes.length})
                    </span>
                  </button>
                )}

                {can('bank_statement_view') && (
                  <button
                    onClick={() => setActiveSubTab('bank_statement')}
                    className={`py-2 px-3 rounded-xl text-xs sm:text-sm font-semibold transition-all flex items-center gap-1.5 cursor-pointer active:scale-95 ${
                      activeSubTab === 'bank_statement'
                        ? 'bg-[#007AFF] text-white shadow-sm font-bold'
                        : 'bg-slate-100 hover:bg-slate-200/80 text-slate-700'
                    }`}
                  >
                    <FileSpreadsheet size={15} />
                    <span>گردش حساب</span>
                  </button>
                )}

                {can('cheques_manage') && (
                  <button
                    onClick={() => setActiveSubTab('cheques_management')}
                    className={`py-2 px-3 rounded-xl text-xs sm:text-sm font-semibold transition-all flex items-center gap-1.5 cursor-pointer active:scale-95 ${
                      activeSubTab === 'cheques_management'
                        ? 'bg-[#007AFF] text-white shadow-sm font-bold'
                        : 'bg-slate-100 hover:bg-slate-200/80 text-slate-700'
                    }`}
                  >
                    <BookOpen size={15} />
                    <span>چک و دسته‌چک</span>
                    <span className={`text-[11px] font-bold tabular-nums ${activeSubTab === 'cheques_management' ? 'text-white/90' : 'text-slate-500'}`}>
                      ({fyCheques.length})
                    </span>
                  </button>
                )}

                {can('parties_report_view') && (
                  <button
                    onClick={() => setActiveSubTab('parties_report')}
                    className={`py-2 px-3 rounded-xl text-xs sm:text-sm font-semibold transition-all flex items-center gap-1.5 cursor-pointer active:scale-95 ${
                      activeSubTab === 'parties_report'
                        ? 'bg-[#007AFF] text-white shadow-sm font-bold'
                        : 'bg-slate-100 hover:bg-slate-200/80 text-slate-700'
                    }`}
                  >
                    <Users size={15} />
                    <span>حساب اشخاص</span>
                  </button>
                )}
              </>
            )}

            {/* Category 4: Warehouse, Inventory, Kardex & Recipes */}
            {(showAllSubTabs || activeCategory === 'inventory') && (
              <>
                {can('stock_view') && (
                  <button
                    onClick={() => setActiveSubTab('warehouses_inventory')}
                    className={`py-2 px-3 rounded-xl text-xs sm:text-sm font-semibold transition-all flex items-center gap-1.5 cursor-pointer active:scale-95 ${
                      activeSubTab === 'warehouses_inventory'
                        ? 'bg-[#007AFF] text-white shadow-sm font-bold'
                        : 'bg-slate-100 hover:bg-slate-200/80 text-slate-700'
                    }`}
                  >
                    <Package size={15} />
                    <span>انبارها و موجودی</span>
                    <span className={`text-[11px] font-bold tabular-nums ${activeSubTab === 'warehouses_inventory' ? 'text-white/90' : 'text-slate-500'}`}>
                      ({warehouses.length})
                    </span>
                  </button>
                )}

                {can('recipe_view') && (
                  <button
                    onClick={() => setActiveSubTab('production_recipes')}
                    className={`py-2 px-3 rounded-xl text-xs sm:text-sm font-semibold transition-all flex items-center gap-1.5 cursor-pointer active:scale-95 ${
                      activeSubTab === 'production_recipes'
                        ? 'bg-[#007AFF] text-white shadow-sm font-bold'
                        : 'bg-slate-100 hover:bg-slate-200/80 text-slate-700'
                    }`}
                  >
                    <Utensils size={15} />
                    <span>فرمول غذا</span>
                    <span className={`text-[11px] font-bold tabular-nums ${activeSubTab === 'production_recipes' ? 'text-white/90' : 'text-slate-500'}`}>
                      ({recipes.length})
                    </span>
                  </button>
                )}

                {can('stock_transfer') && (
                  <button
                    onClick={() => setActiveSubTab('transfers')}
                    className={`py-2 px-3 rounded-xl text-xs sm:text-sm font-semibold transition-all flex items-center gap-1.5 cursor-pointer active:scale-95 ${
                      activeSubTab === 'transfers'
                        ? 'bg-[#007AFF] text-white shadow-sm font-bold'
                        : 'bg-slate-100 hover:bg-slate-200/80 text-slate-700'
                    }`}
                  >
                    <ArrowLeftRight size={15} />
                    <span>حواله انتقال</span>
                    <span className={`text-[11px] font-bold tabular-nums ${activeSubTab === 'transfers' ? 'text-white/90' : 'text-slate-500'}`}>
                      ({warehouseTransfers.length})
                    </span>
                  </button>
                )}

                {can('stock_kardex') && (
                  <button
                    onClick={() => setActiveSubTab('stock_kardex')}
                    className={`py-2 px-3 rounded-xl text-xs sm:text-sm font-semibold transition-all flex items-center gap-1.5 cursor-pointer active:scale-95 ${
                      activeSubTab === 'stock_kardex'
                        ? 'bg-[#007AFF] text-white shadow-sm font-bold'
                        : 'bg-slate-100 hover:bg-slate-200/80 text-slate-700'
                    }`}
                  >
                    <FileSpreadsheet size={15} />
                    <span>کاردکس کالا</span>
                  </button>
                )}
              </>
            )}

            {/* Category 5: Formal Accounting Ledgers & Statements */}
            {(showAllSubTabs || activeCategory === 'formal_ledgers') && (
              <>
                {(can('financial_statements_view') || can('profit_loss_view')) && (
                  <button
                    onClick={() => setActiveSubTab('financial_statements')}
                    className={`py-2 px-3 rounded-xl text-xs sm:text-sm font-semibold transition-all flex items-center gap-1.5 cursor-pointer active:scale-95 ${
                      activeSubTab === 'financial_statements'
                        ? 'bg-[#007AFF] text-white shadow-sm font-bold'
                        : 'bg-slate-100 hover:bg-slate-200/80 text-slate-700'
                    }`}
                  >
                    <Scale size={15} />
                    <span>ترازنامه</span>
                  </button>
                )}

                {can('journal_entries_manage') && (
                  <button
                    onClick={() => setActiveSubTab('journal_entries')}
                    className={`py-2 px-3 rounded-xl text-xs sm:text-sm font-semibold transition-all flex items-center gap-1.5 cursor-pointer active:scale-95 ${
                      activeSubTab === 'journal_entries'
                        ? 'bg-[#007AFF] text-white shadow-sm font-bold'
                        : 'bg-slate-100 hover:bg-slate-200/80 text-slate-700'
                    }`}
                  >
                    <BookOpen size={15} />
                    <span>اسناد دوبل</span>
                  </button>
                )}

                {can('general_ledger_view') && (
                  <button
                    onClick={() => setActiveSubTab('general_ledger')}
                    className={`py-2 px-3 rounded-xl text-xs sm:text-sm font-semibold transition-all flex items-center gap-1.5 cursor-pointer active:scale-95 ${
                      activeSubTab === 'general_ledger'
                        ? 'bg-[#007AFF] text-white shadow-sm font-bold'
                        : 'bg-slate-100 hover:bg-slate-200/80 text-slate-700'
                    }`}
                  >
                    <FileSpreadsheet size={15} />
                    <span>دفتر کل</span>
                  </button>
                )}

                {can('chart_of_accounts_manage') && (
                  <button
                    onClick={() => setActiveSubTab('chart_of_accounts')}
                    className={`py-2 px-3 rounded-xl text-xs sm:text-sm font-semibold transition-all flex items-center gap-1.5 cursor-pointer active:scale-95 ${
                      activeSubTab === 'chart_of_accounts'
                        ? 'bg-[#007AFF] text-white shadow-sm font-bold'
                        : 'bg-slate-100 hover:bg-slate-200/80 text-slate-700'
                    }`}
                  >
                    <Layers size={15} />
                    <span>کدینگ حساب‌ها</span>
                  </button>
                )}

                {can('fiscal_year_manage') && (
                  <button
                    onClick={() => setActiveSubTab('fiscal_years')}
                    className={`py-2 px-3 rounded-xl text-xs sm:text-sm font-semibold transition-all flex items-center gap-1.5 cursor-pointer active:scale-95 ${
                      activeSubTab === 'fiscal_years'
                        ? 'bg-[#007AFF] text-white shadow-sm font-bold'
                        : 'bg-slate-100 hover:bg-slate-200/80 text-slate-700'
                    }`}
                  >
                    <Calendar size={15} />
                    <span>سال مالی</span>
                    {isClosedYear && (
                      <Lock size={12} className={activeSubTab === 'fiscal_years' ? 'text-amber-200' : 'text-amber-500'} />
                    )}
                  </button>
                )}
              </>
            )}
          </div>

          {/* Contextual Plain-Language Guide Banner (shown only when step guide switch is ON) */}
          {showStepTracker && (
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2.5">
            <div className="flex items-start gap-2.5">
              <div className="w-7 h-7 rounded-xl bg-blue-100 text-blue-700 flex items-center justify-center shrink-0 mt-0.5">
                <Lightbulb size={15} />
              </div>
              <div className="text-xs leading-relaxed text-slate-700">
                {activeSubTab === 'financial_kpi' && (
                  <>
                    <strong className="text-slate-900">راهنمای این بخش (داشبورد سلامت مالی):</strong> در این صفحه خلاصه کل فروش، هزینه‌ها، موجودی بانک‌ها و درصد سود خالص کسب‌وکار را به صورت نمودار و کارت‌های ساده مشاهده می‌کنید.
                  </>
                )}
                {activeSubTab === 'profit_loss' && (
                  <>
                    <strong className="text-slate-900">راهنمای این بخش (سود و زیان عملیاتی):</strong> در اینجا فرمول ساده «فروش منهای بهای مواد مصرف‌شده منهای هزینه‌ها و حقوق = سود خالص واقعی» محاسبه می‌شود تا بدانید دقیقاً چقدر سود خالص برایتان مانده است.
                  </>
                )}
                {activeSubTab === 'purchases_expenses' && (
                  <>
                    <strong className="text-slate-900">راهنمای این بخش (ثبت خرید و هزینه):</strong> هر زمان مواد اولیه برای انبار می‌خرید روی «ثبت خرید انبار» و هر زمان قبض، اجاره یا پیک پرداخت می‌کنید روی «ثبت هزینه جاری» کلیک کنید.
                  </>
                )}
                {activeSubTab === 'staff_payroll' && (
                  <>
                    <strong className="text-slate-900">راهنمای این بخش (حقوق و دستمزد):</strong> ابتدا مشخصات پرسنل و پایه حقوقشان را تعریف کنید و سپس هر زمان حقوق، مساعده یا پاداش پرداخت کردید، فیش آن را در این بخش ثبت نمایید.
                  </>
                )}
                {activeSubTab === 'banking_cash' && (
                  <>
                    <strong className="text-slate-900">راهنمای این بخش (بانک‌ها و صندوق):</strong> حساب‌های بانکی (متصل به کارتخوان) و صندوق پول نقد خود را در اینجا تعریف کنید. همچنین می‌توانید بین حساب‌ها انتقال وجه یا واریز/برداشت دستی ثبت کنید.
                  </>
                )}
                {activeSubTab === 'bank_statement' && (
                  <>
                    <strong className="text-slate-900">راهنمای این بخش (ریز گردش بانک و صندوق):</strong> مانند پرینت حساب بانکی، تمام پول‌های واردشده از فروش و پول‌های خارج‌شده بابت خرید یا حقوق را خط‌به‌خط با مانده لحظه‌ای مشاهده کنید.
                  </>
                )}
                {activeSubTab === 'cheques_management' && (
                  <>
                    <strong className="text-slate-900">راهنمای این بخش (چک و دسته‌چک صیادی):</strong> چک‌هایی که به فروشندگان می‌دهید یا از مشتریان می‌گیرید را اینجا ثبت کنید تا در سررسید هشدار بگیرید و با یک کلیک وضعیت آن را «پاس شده» یا «خرج شده» کنید.
                  </>
                )}
                {activeSubTab === 'parties_report' && (
                  <>
                    <strong className="text-slate-900">راهنمای این بخش (حساب اشخاص و طرف‌حساب‌ها):</strong> لیست تمام تامین‌کنندگان، فروشندگان و مشتریان به همراه ریز فاکتورهای نقد و نسیه و مانده بدهی یا طلب شما با هر شخص در این صفحه نمایش داده می‌شود.
                  </>
                )}
                {activeSubTab === 'warehouses_inventory' && (
                  <>
                    <strong className="text-slate-900">راهنمای این بخش (انبارداری و موجودی زنده):</strong> در این بخش انبارها (مرکزی، آشپزخانه و...) و کالاهای مصرفی را تعریف می‌کنید. رنگ قرمز یا زرد نشان‌دهنده کالاهایی است که موجودی آن‌ها رو به اتمام است.
                  </>
                )}
                {activeSubTab === 'production_recipes' && (
                  <>
                    <strong className="text-slate-900">راهنمای این بخش (فرمول ساخت غذا / رسپی):</strong> مشخص کنید هر غذا از چه مواد اولیه‌ای و به چه مقدار تشکیل شده است تا هم قیمت تمام‌شده یک پرس غذا مشخص شود و هم با هر فروش، خودکار از انبار کسر گردد.
                  </>
                )}
                {activeSubTab === 'transfers' && (
                  <>
                    <strong className="text-slate-900">راهنمای این بخش (حواله بین انبارها):</strong> وقتی جنسی را از انبار مرکزی به انبار آشپزخانه یا بار منتقل می‌کنید، با ثبت حواله انتقال، موجودی هر دو انبار به صورت دقیق به‌روز می‌شود.
                  </>
                )}
                {activeSubTab === 'stock_kardex' && (
                  <>
                    <strong className="text-slate-900">راهنمای این بخش (کاردکس کالا):</strong> اگر می‌خواهید بدانید یک کالای خاص (مثلاً گوشت یا پنیر) چه روزهایی خریده شده و در کدام فاکتورهای فروش مصرف شده است، آن کالا را در کاردکس انتخاب کنید.
                  </>
                )}
                {activeSubTab === 'financial_statements' && (
                  <>
                    <strong className="text-slate-900">راهنمای این بخش (ترازنامه و صورت‌های مالی):</strong> ترازنامه نشان می‌دهد در حال حاضر کل دارایی‌های شما (موجودی بانک، صندوق، ارزش کالاهای انبار و طلب‌ها) چقدر است و در مقابل چقدر بدهی و سرمایه دارید.
                  </>
                )}
                {activeSubTab === 'journal_entries' && (
                  <>
                    <strong className="text-slate-900">راهنمای این بخش (اسناد حسابداری خودکار):</strong> تمام فروش‌ها، خریدها و پرداخت‌های شما به صورت خودکار توسط سیستم به اسناد استاندارد حسابداری (بدهکار/بستانکار) تبدیل شده و در این دفتر ثبت می‌شوند.
                  </>
                )}
                {activeSubTab === 'general_ledger' && (
                  <>
                    <strong className="text-slate-900">راهنمای این بخش (دفتر کل و معین):</strong> خلاصه گردش و مانده هر حساب (از صندوق و بانک گرفته تا فروش و هزینه‌ها) به تفکیک سرفصل‌های استاندارد حسابداری در این بخش قابل بررسی است.
                  </>
                )}
                {activeSubTab === 'chart_of_accounts' && (
                  <>
                    <strong className="text-slate-900">راهنمای این بخش (سرفصل‌ها و کدینگ حساب‌ها):</strong> درختواره استاندارد حساب‌های مالی (دارایی، بدهی، سرمایه، درآمد و هزینه) که به صورت پیش‌فرض تنظیم شده و در صورت نیاز قابل شخصی‌سازی است.
                  </>
                )}
                {activeSubTab === 'fiscal_years' && (
                  <>
                    <strong className="text-slate-900">راهنمای این بخش (سال مالی و بستن حساب‌ها):</strong> تعریف و سوییچ بین سال‌های مالی، بستن حساب‌های موقت و صدور اسناد اختتامیه و افتتاحیه، انتقال چک‌های در جریان و بکاپ‌گیری سال‌به‌سال.
                  </>
                )}
              </div>
            </div>

            <button
              onClick={() => setIsBeginnerGuideOpen(true)}
              className="text-[11px] font-bold text-[#007AFF] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
            >
              معنی اصطلاحات ←
            </button>
          </div>
          )}
        </div>

        {/* ----------------- SUB-TAB: FINANCIAL KPI DASHBOARD ----------------- */}
        {activeSubTab === 'financial_kpi' && (
          <FinancialKpiDashboardTab onNavigateToTab={(tab) => setActiveSubTab(tab)} />
        )}

        {/* ----------------- SUB-TAB: FINANCIAL STATEMENTS & BALANCE SHEET ----------------- */}
        {activeSubTab === 'financial_statements' && (
          <FinancialStatementsTab />
        )}

        {/* ----------------- SUB-TAB: DOUBLE-ENTRY JOURNAL ENTRIES & DAYBOOK ----------------- */}
        {activeSubTab === 'journal_entries' && (
          <JournalEntriesTab />
        )}

        {/* ----------------- SUB-TAB: GENERAL & SUBSIDIARY LEDGER ----------------- */}
        {activeSubTab === 'general_ledger' && (
          <GeneralLedgerTab />
        )}

        {/* ----------------- SUB-TAB: 4-LEVEL CHART OF ACCOUNTS (COA) ----------------- */}
        {activeSubTab === 'chart_of_accounts' && (
          <ChartOfAccountsTab />
        )}

        {/* ----------------- SUB-TAB: FISCAL YEARS & CLOSING ----------------- */}
        {activeSubTab === 'fiscal_years' && (
          <FiscalYearTab />
        )}

        {/* ----------------- SUB-TAB: BANKING & CASH DESKS ----------------- */}
        {activeSubTab === 'banking_cash' && (
          <BankingAndCashTab
            onNavigateToStatement={(accFilter) => {
              setStatementInitialFilter(accFilter || 'all');
              setActiveSubTab('bank_statement');
            }}
          />
        )}

        {/* ----------------- SUB-TAB: CHEQUES & CHEQUEBOOKS ----------------- */}
        {activeSubTab === 'cheques_management' && (
          <ChequesTab />
        )}

        {/* ----------------- SUB-TAB: BANK STATEMENT & LEDGER ----------------- */}
        {activeSubTab === 'bank_statement' && (
          <BankStatementTab
            defaultAccountFilter={statementInitialFilter}
          />
        )}

        {/* ----------------- SUB-TAB: WAREHOUSES & LIVE INVENTORY ----------------- */}
        {activeSubTab === 'warehouses_inventory' && (
          <WarehousesInventoryTab
            onOpenNewWarehouse={() => {
              setEditingWarehouse(null);
              setIsWarehouseModalOpen(true);
            }}
            onEditWarehouse={(wh) => {
              setEditingWarehouse(wh);
              setIsWarehouseModalOpen(true);
            }}
            onOpenNewMaterial={() => {
              setEditingMaterial(null);
              setIsMaterialModalOpen(true);
            }}
            onEditMaterial={(mat) => {
              setEditingMaterial(mat);
              setIsMaterialModalOpen(true);
            }}
            onOpenNewTransfer={() => {
              setIsTransferModalOpen(true);
            }}
            onOpenAdjustModal={(whId, matId) => {
              setAdjustWhId(whId);
              setAdjustMatId(matId);
              setIsStockAdjustModalOpen(true);
            }}
            onSelectKardexMaterial={(matId) => {
              setKardexMaterialId(matId);
              setActiveSubTab('stock_kardex');
            }}
          />
        )}

        {/* ----------------- SUB-TAB: WAREHOUSE TRANSFERS ----------------- */}
        {activeSubTab === 'transfers' && (
          <WarehouseTransfersTab
            onOpenNewTransfer={() => setIsTransferModalOpen(true)}
            onViewReceipt={(transfer) => {
              setSelectedTransferForReceipt(transfer);
              setIsTransferReceiptOpen(true);
            }}
          />
        )}

        {/* ----------------- SUB-TAB: PRODUCTION RECIPES & COGS ----------------- */}
        {activeSubTab === 'production_recipes' && (
          <ProductionRecipesTab
            onOpenRecipeModal={(recipe, menuItemId) => {
              setEditingRecipe(recipe || null);
              setRecipeTargetMenuItemId(menuItemId || null);
              setIsRecipeModalOpen(true);
            }}
          />
        )}

        {/* ----------------- SUB-TAB: STOCK KARDEX LEDGER ----------------- */}
        {activeSubTab === 'stock_kardex' && (
          <StockKardexTab key={kardexMaterialId ?? 'all'} initialMaterialId={kardexMaterialId} />
        )}

        {/* ----------------- SUB-TAB: PURCHASES & EXPENSES ----------------- */}
        {activeSubTab === 'purchases_expenses' && (
          <div className="space-y-6">
            {/* KPI Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs flex items-center justify-between">
                <div>
                  <span className="text-xs font-semibold text-slate-500">کل خریدها و هزینه‌ها</span>
                  <h3 className="text-xl font-bold text-slate-800 mt-1">
                    {formatCurrency(fyExpenses.reduce((s, e) => s + e.amount, 0))}
                  </h3>
                  <span className="text-[11px] text-slate-400 mt-1 block">{fyExpenses.length} فاکتور در سال مالی</span>
                </div>
                <div className="w-12 h-12 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
                  <Calculator size={22} />
                </div>
              </div>

              <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs flex items-center justify-between">
                <div>
                  <span className="text-xs font-semibold text-amber-700">خرید مواد اولیه و ملزومات</span>
                  <h3 className="text-xl font-bold text-amber-800 mt-1">
                    {formatCurrency(fyExpenses.filter(e => e.type === 'material').reduce((s, e) => s + e.amount, 0))}
                  </h3>
                  <span className="text-[11px] text-amber-600/80 mt-1 block">
                    {fyExpenses.filter(e => e.type === 'material').length} خرید انبار
                  </span>
                </div>
                <div className="w-12 h-12 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center">
                  <ShoppingBag size={22} />
                </div>
              </div>

              <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs flex items-center justify-between">
                <div>
                  <span className="text-xs font-semibold text-rose-700">هزینه‌های اداری و جاری</span>
                  <h3 className="text-xl font-bold text-rose-800 mt-1">
                    {formatCurrency(fyExpenses.filter(e => e.type === 'general_expense').reduce((s, e) => s + e.amount, 0))}
                  </h3>
                  <span className="text-[11px] text-rose-600/80 mt-1 block">قبوض، اجاره، تعمیرات و...</span>
                </div>
                <div className="w-12 h-12 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center">
                  <Receipt size={22} />
                </div>
              </div>

              <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs flex items-center justify-between">
                <div>
                  <span className="text-xs font-semibold text-orange-700">بدهی‌ها / نسیه‌های تسویه نشده</span>
                  <h3 className="text-xl font-bold text-orange-800 mt-1">
                    {formatCurrency(totalPendingPayables)}
                  </h3>
                  <span className="text-[11px] text-orange-600/80 mt-1 block">
                    {fyExpenses.filter(e => e.status === 'pending').length} فاکتور معوق
                  </span>
                </div>
                <div className="w-12 h-12 rounded-xl bg-orange-50 text-orange-600 flex items-center justify-center">
                  <Clock size={22} />
                </div>
              </div>
            </div>

            {/* Filter and Search Bar */}
            <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs flex flex-col md:flex-row justify-between items-center gap-3">
              <div className="flex flex-wrap items-center gap-2 w-full md:w-auto">
                <button
                  onClick={() => setExpenseTypeFilter('all')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                    expenseTypeFilter === 'all' ? 'bg-slate-800 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  همه ثبت‌ها ({fyExpenses.length})
                </button>
                <button
                  onClick={() => setExpenseTypeFilter('material')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                    expenseTypeFilter === 'material' ? 'bg-amber-600 text-white' : 'bg-amber-50 text-amber-700 hover:bg-amber-100'
                  }`}
                >
                  مواد اولیه ({fyExpenses.filter(e => e.type === 'material').length})
                </button>
                <button
                  onClick={() => setExpenseTypeFilter('general_expense')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                    expenseTypeFilter === 'general_expense' ? 'bg-rose-600 text-white' : 'bg-rose-50 text-rose-700 hover:bg-rose-100'
                  }`}
                >
                  هزینه‌های جاری ({fyExpenses.filter(e => e.type === 'general_expense').length})
                </button>
                <button
                  onClick={() => setExpenseTypeFilter('pending')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                    expenseTypeFilter === 'pending' ? 'bg-orange-600 text-white' : 'bg-orange-50 text-orange-700 hover:bg-orange-100'
                  }`}
                >
                  نسیه / بدهی تسویه نشده ({fyExpenses.filter(e => e.status === 'pending').length})
                </button>
              </div>

              {/* Search input */}
              <div className="relative w-full md:w-72">
                <input
                  type="text"
                  value={expenseSearchQuery}
                  onChange={e => setExpenseSearchQuery(e.target.value)}
                  placeholder="جستجو کالا، فروشنده، دسته‌بندی..."
                  className="w-full pl-4 pr-9 py-2 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white text-xs outline-none"
                />
                <Search size={16} className="absolute right-3 top-2.5 text-slate-400" />
              </div>
            </div>

            {/* Table of Purchases & Expenses */}
            <div ref={expenseTableRef} className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-right text-sm">
                  <thead className="bg-slate-50 text-slate-500 text-xs font-bold border-b border-slate-100">
                    <tr>
                      <th className="py-3.5 px-4">نوع</th>
                      <th className="py-3.5 px-4">عنوان خرید / هزینه</th>
                      <th className="py-3.5 px-4">دسته‌بندی</th>
                      <th className="py-3.5 px-4">طرف‌حساب / تامین‌کننده</th>
                      <th className="py-3.5 px-4 text-center">انبار مقصد</th>
                      <th className="py-3.5 px-4">مقدار / واحد</th>
                      <th className="py-3.5 px-4">مبلغ ({getCurrencyLabel()})</th>
                      <th className="py-3.5 px-4">روش پرداخت</th>
                      <th className="py-3.5 px-4">وضعیت</th>
                      <th className="py-3.5 px-4">تاریخ</th>
                      <th className="py-3.5 px-4 text-center">عملیات</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {displayExpenses.length === 0 ? (
                      <tr>
                        <td colSpan={11} className="py-12 text-center text-slate-400 text-xs">
                          هیچ موردی ثبت نشده است. از دکمه‌های بالا برای ثبت فاکتور استفاده کنید.
                        </td>
                      </tr>
                    ) : (
                      paginatedExpenses.map(e => (
                        <tr key={e.id} className="hover:bg-slate-50/70 transition-colors">
                          <td className="py-3.5 px-4">
                            <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold ${
                              e.type === 'material'
                                ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                : 'bg-rose-50 text-rose-800 border border-rose-200'
                            }`}>
                              {e.type === 'material' ? <ShoppingBag size={12} /> : <Receipt size={12} />}
                              <span>{e.type === 'material' ? 'مواد اولیه' : 'هزینه جاری'}</span>
                            </span>
                          </td>
                          <td className="py-3.5 px-4 font-bold text-slate-800">
                            <div>{e.title}</div>
                            {e.invoiceNumber && (
                              <span className="text-[10px] text-slate-400 font-mono">شماره: {e.invoiceNumber}</span>
                            )}
                          </td>
                          <td className="py-3.5 px-4 text-xs text-slate-600">{e.category}</td>
                          <td className="py-3.5 px-4 text-xs font-medium text-slate-700">{e.supplierOrPerson || '-'}</td>
                          <td className="py-3.5 px-4 text-center">
                            {e.type === 'material' ? (
                              <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-amber-50 text-amber-900 border border-amber-200">
                                {e.warehouseName || 'انبار مرکزی'}
                              </span>
                            ) : (
                              <span className="text-slate-400 text-xs">-</span>
                            )}
                          </td>
                          <td className="py-3.5 px-4 text-xs text-slate-600">
                            {e.quantity ? `${e.quantity} ${e.unit || ''}` : '-'}
                          </td>
                          <td className="py-3.5 px-4 font-bold text-slate-800 text-sm whitespace-nowrap">
                            {formatCurrency(e.amount)}
                          </td>
                          <td className="py-3.5 px-4 text-xs text-slate-600">
                            {e.paymentMethod === 'card' ? 'کارت / بانک' :
                             e.paymentMethod === 'cash' ? 'نقدی' :
                             e.paymentMethod === 'credit' ? 'نسیه' : 'چک'}
                          </td>
                          <td className="py-3.5 px-4">
                            <button
                              type="button"
                              onClick={() => handleToggleExpenseStatus(e)}
                              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                                e.status === 'paid'
                                  ? 'bg-teal-50 text-teal-700 hover:bg-teal-100'
                                  : 'bg-orange-50 text-orange-700 hover:bg-orange-100 animate-pulse'
                              }`}
                              title="کلیک برای تغییر وضعیت تسویه"
                            >
                              {e.status === 'paid' ? (
                                <>
                                  <CheckCircle2 size={13} />
                                  <span>تسویه شد</span>
                                </>
                              ) : (
                                <>
                                  <Clock size={13} />
                                  <span>نسیه / معوق</span>
                                </>
                              )}
                            </button>
                          </td>
                          <td className="py-3.5 px-4 text-xs text-slate-500 whitespace-nowrap">
                            {format(new Date(e.date), 'yyyy/MM/dd')}
                          </td>
                          <td className="py-3.5 px-4">
                            <div className="flex items-center justify-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  if (!guardClosedYearMutation('ویرایش فاکتور')) return;
                                  setEditingExpense(e);
                                  setPurchaseDefaultType(e.type);
                                  setIsPurchaseModalOpen(true);
                                }}
                                className="p-1.5 text-slate-500 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors cursor-pointer"
                                title="ویرایش"
                              >
                                <Edit2 size={16} />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteExpense(e.id)}
                                className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                                title="حذف"
                              >
                                <Trash2 size={16} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
              <PaginationBar
                currentPage={safeExpensePage}
                totalItems={displayExpenses.length}
                pageSize={expensePageSize}
                onPageChange={setExpensePage}
                onPageSizeChange={setExpensePageSize}
                itemLabel="فاکتور"
                scrollTargetRef={expenseTableRef}
              />
            </div>
          </div>
        )}

        {/* ----------------- SUB-TAB 2: STAFF & PAYROLL ----------------- */}
        {activeSubTab === 'staff_payroll' && (
          <div className="space-y-6">
            {/* Top Bar for Staff Module */}
            <div className="bg-white p-5 rounded-3xl border border-slate-200 shadow-sm flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
              <div>
                <h2 className="text-xl font-bold text-slate-800">لیست پرسنل و سوابق حقوق و دستمزد</h2>
                <p className="text-xs text-slate-500 mt-1">
                  تعریف کارمندان، ثبت مبالغ واریزی حقوق ماهانه و شناسایی آنی هزینه در سود و زیان
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    setEditingEmployee(null);
                    setIsEmployeeModalOpen(true);
                  }}
                  className="py-2.5 px-4 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-bold text-xs shadow-md shadow-teal-500/20 flex items-center gap-1.5 transition-all cursor-pointer"
                >
                  <Plus size={16} />
                  <span>ثبت پرسنل جدید</span>
                </button>

                <button
                  onClick={() => {
                    if (!guardClosedYearMutation('ثبت فیش حقوقی جدید')) return;
                    setSelectedEmpForSalary(undefined);
                    setIsSalaryModalOpen(true);
                  }}
                  className="py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs shadow-md shadow-blue-500/20 flex items-center gap-1.5 transition-all cursor-pointer"
                >
                  <DollarSign size={16} />
                  <span>ثبت فیش حقوقی جدید</span>
                </button>
              </div>
            </div>

            {/* Staff Cards Grid */}
            <div>
              <h3 className="text-sm font-bold text-slate-700 mb-3 flex items-center gap-2">
                <Users size={18} className="text-teal-600" />
                <span>پرسنل شاغل ({employees.length} نفر)</span>
              </h3>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {employees.length === 0 ? (
                  <div className="col-span-full bg-white p-8 rounded-3xl border border-slate-200 text-center text-slate-400 text-xs">
                    هنوز هیچ کارمندی تعریف نشده است. با زدن دکمه «ثبت پرسنل جدید» نخستین عضو تیم خود را اضافه کنید.
                  </div>
                ) : (
                  employees.map(emp => {
                    const stats = staffPayrollStats.get(emp.id!) || { totalPaid: 0, count: 0 };
                    return (
                      <div key={emp.id} className="bg-white p-5 rounded-3xl border border-slate-200 shadow-xs flex flex-col justify-between gap-4">
                        <div className="flex items-start justify-between">
                          <div className="flex items-center gap-3">
                            <div className="w-12 h-12 rounded-2xl bg-teal-50 text-teal-700 font-bold text-base flex items-center justify-center">
                              {(emp.name || 'ک').charAt(0)}
                            </div>
                            <div>
                              <h4 className="font-bold text-sm text-slate-800">{emp.name}</h4>
                              <span className="text-xs text-teal-600 font-medium">{emp.roleTitle}</span>
                            </div>
                          </div>

                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingEmployee(emp);
                                setIsEmployeeModalOpen(true);
                              }}
                              className="p-1.5 text-slate-400 hover:text-blue-600 rounded-lg transition-colors cursor-pointer"
                              title="ویرایش"
                            >
                              <Edit2 size={16} />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteEmployee(emp.id)}
                              className="p-1.5 text-slate-400 hover:text-rose-600 rounded-lg transition-colors cursor-pointer"
                              title="حذف"
                            >
                              <Trash2 size={16} />
                            </button>
                          </div>
                        </div>

                        <div className="space-y-1.5 pt-2 border-t border-slate-100 text-xs">
                          <div className="flex justify-between text-slate-500">
                            <span>حقوق پایه توافقی:</span>
                            <span className="font-bold text-slate-800">{formatCurrency(emp.baseSalary)}</span>
                          </div>
                          <div className="flex justify-between text-slate-500">
                            <span>شماره تماس:</span>
                            <span className="font-mono text-slate-700" dir="ltr">{emp.phone || '-'}</span>
                          </div>
                          <div className="flex justify-between text-slate-500">
                            <span>کل حقوق پرداختی تا کنون:</span>
                            <span className="font-bold text-emerald-700">{formatCurrency(stats.totalPaid)}</span>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => {
                            if (!guardClosedYearMutation('ثبت پرداخت حقوق')) return;
                            setSelectedEmpForSalary(emp.id);
                            setIsSalaryModalOpen(true);
                          }}
                          className="w-full py-2 px-3 rounded-xl bg-teal-50 hover:bg-teal-100 text-teal-700 text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <DollarSign size={14} />
                          <span>ثبت پرداخت حقوق به {emp.name.split(' ')[0]}</span>
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Salary Payments History Table */}
            <div ref={salaryTableRef} className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
              <div className="p-5 border-b border-slate-100 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <FileText size={20} className="text-teal-600" />
                  <h3 className="font-bold text-base text-slate-800">تاریخچه پرداخت حقوق پرسنل ({activeFiscalYear?.title || 'سال مالی'})</h3>
                </div>
                <span className="text-xs bg-teal-50 text-teal-700 font-bold px-3 py-1 rounded-full">
                  مجموع پرداخت‌ها: {formatCurrency(fySalaries.reduce((s, p) => s + p.totalPaid, 0))}
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-right text-sm">
                  <thead className="bg-slate-50 text-slate-500 text-xs font-bold border-b border-slate-100">
                    <tr>
                      <th className="py-3.5 px-4">نام کارمند</th>
                      <th className="py-3.5 px-4">دوره / ماه حقوق</th>
                      <th className="py-3.5 px-4">حقوق پایه</th>
                      <th className="py-3.5 px-4">پاداش / اضافه</th>
                      <th className="py-3.5 px-4">کسورات / مساعده</th>
                      <th className="py-3.5 px-4">خالص پرداختی</th>
                      <th className="py-3.5 px-4">تاریخ پرداخت</th>
                      <th className="py-3.5 px-4">روش پرداخت</th>
                      <th className="py-3.5 px-4 text-center">عملیات</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {fySalaries.length === 0 ? (
                      <tr>
                        <td colSpan={9} className="py-10 text-center text-slate-400 text-xs">
                          هیچ پرداخت حقوقی در این سال مالی ثبت نشده است.
                        </td>
                      </tr>
                    ) : (
                      paginateItems(fySalaries, salaryPage, salaryPageSize).paginated.map(sp => (
                        <tr key={sp.id} className="hover:bg-slate-50/70 transition-colors">
                          <td className="py-3.5 px-4 font-bold text-slate-800">{sp.employeeName}</td>
                          <td className="py-3.5 px-4 text-xs text-slate-600">{sp.periodMonth}</td>
                          <td className="py-3.5 px-4 text-xs text-slate-700">{formatCurrency(sp.baseAmount)}</td>
                          <td className="py-3.5 px-4 text-xs text-emerald-600">
                            {sp.bonusAmount > 0 ? `+ ${formatCurrency(sp.bonusAmount)}` : '-'}
                          </td>
                          <td className="py-3.5 px-4 text-xs text-rose-600">
                            {sp.deductionsAmount > 0 ? `- ${formatCurrency(sp.deductionsAmount)}` : '-'}
                          </td>
                          <td className="py-3.5 px-4 font-bold text-emerald-700 text-sm whitespace-nowrap">
                            {formatCurrency(sp.totalPaid)}
                          </td>
                          <td className="py-3.5 px-4 text-xs text-slate-500 whitespace-nowrap">
                            {format(new Date(sp.paymentDate), 'yyyy/MM/dd')}
                          </td>
                          <td className="py-3.5 px-4 text-xs text-slate-600">
                            {sp.paymentMethod === 'card' ? 'کارت به کارت' : sp.paymentMethod === 'cash' ? 'نقدی' : 'چک'}
                            {sp.trackingNumber && <span className="block text-[10px] text-slate-400 font-mono">پیگیری: {sp.trackingNumber}</span>}
                          </td>
                          <td className="py-3.5 px-4 text-center">
                            <button
                              type="button"
                              onClick={() => handleDeleteSalaryPayment(sp.id)}
                              className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                              title="حذف"
                            >
                              <Trash2 size={16} />
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
              <PaginationBar
                currentPage={Math.min(salaryPage, Math.max(1, salaryPageSize > 0 ? Math.ceil(fySalaries.length / salaryPageSize) : 1))}
                totalItems={fySalaries.length}
                pageSize={salaryPageSize}
                onPageChange={setSalaryPage}
                onPageSizeChange={setSalaryPageSize}
                itemLabel="فیش حقوقی"
                scrollTargetRef={salaryTableRef}
              />
            </div>
          </div>
        )}

        {/* ----------------- SUB-TAB 3: PROFIT & LOSS REPORT ----------------- */}
        {activeSubTab === 'profit_loss' && (
          <div className="space-y-6">
            {/* Filter Bar with Presets and Jalali Custom Date Range */}
            <div className="bg-white p-5 rounded-3xl border border-slate-200 shadow-sm flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
              <div>
                <h2 className="text-xl font-bold text-slate-800">صورت سود و زیان (ساده و کاربردی)</h2>
                <p className="text-xs text-slate-500 mt-1">
                  محاسبه درآمد فروش منهای کلیه خریدها، حقوق پرسنل و هزینه‌ها در بازه انتخابی
                </p>
              </div>

              {/* Date Presets */}
              <div className="flex flex-wrap items-center gap-2">
                {(['fiscal_year', 'today', 'yesterday', 'this_week', 'this_month', 'custom'] as DatePreset[]).map(p => (
                  <button
                    key={p}
                    onClick={() => setDatePreset(p)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                      datePreset === p
                        ? 'bg-blue-600 text-white shadow-sm'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {p === 'fiscal_year' ? (activeFiscalYear?.title || 'کل سال مالی') :
                     p === 'today' ? 'امروز' :
                     p === 'yesterday' ? 'دیروز' :
                     p === 'this_week' ? 'این هفته' :
                     p === 'this_month' ? 'این ماه' : 'بازه انتخابی'}
                  </button>
                ))}

                {datePreset === 'custom' && (
                  <div className="w-56">
                    <DatePicker
                      value={customRange}
                      onChange={(d: any) => setCustomRange(d)}
                      range
                      calendar={persian}
                      locale={persian_fa}
                      calendarPosition="bottom-right"
                      inputClass="w-full px-3 py-1.5 rounded-xl border border-slate-200 bg-slate-50 text-xs"
                    />
                  </div>
                )}

                <button
                  type="button"
                  onClick={handlePrint}
                  className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors cursor-pointer"
                  title="چاپ گزارش سود و زیان"
                >
                  <Printer size={18} />
                </button>
              </div>
            </div>

            {/* Profit / Loss Big Outcome Banner */}
            <div className={`p-6 rounded-3xl border shadow-sm flex flex-col md:flex-row justify-between items-start md:items-center gap-6 ${
              pnlMetrics.netProfit >= 0
                ? 'bg-gradient-to-r from-emerald-500/10 via-teal-500/10 to-transparent border-emerald-300'
                : 'bg-gradient-to-r from-rose-500/10 via-orange-500/10 to-transparent border-rose-300'
            }`}>
              <div className="flex items-center gap-4">
                <div className={`w-16 h-16 rounded-2xl flex items-center justify-center text-white shadow-lg ${
                  pnlMetrics.netProfit >= 0 ? 'bg-emerald-600 shadow-emerald-500/25' : 'bg-rose-600 shadow-rose-500/25'
                }`}>
                  {pnlMetrics.netProfit >= 0 ? <TrendingUp size={32} /> : <TrendingDown size={32} />}
                </div>
                <div>
                  <span className="text-xs font-bold text-slate-500">
                    نتیجه عملکرد دوره ({datePreset === 'fiscal_year' ? (activeFiscalYear?.title || 'کل سال مالی') : datePreset === 'today' ? 'امروز' : datePreset === 'this_month' ? 'این ماه' : 'بازه مشخص شده'}):
                  </span>
                  <h3 className={`text-3xl font-black mt-1 ${pnlMetrics.netProfit >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                    {pnlMetrics.netProfit >= 0 ? 'سود خالص: ' : 'زیان دوره: '}
                    {formatCurrency(Math.abs(pnlMetrics.netProfit))}
                  </h3>
                  <p className="text-xs text-slate-500 mt-1">
                    حاشیه سود خالص: <span className="font-bold text-slate-700">{pnlMetrics.netProfitMarginPercentage.toFixed(1)}%</span> از کل مبلغ فروش
                  </p>
                </div>
              </div>

              <div className="bg-white/80 backdrop-blur-xs p-4 rounded-2xl border border-slate-200/80 text-xs space-y-1 min-w-[200px]">
                <div className="flex justify-between text-slate-600">
                  <span>تعداد فاکتورهای فروش:</span>
                  <span className="font-bold text-slate-800">{pnlMetrics.totalInvoices} فاکتور</span>
                </div>
                <div className="flex justify-between text-slate-600">
                  <span>میانگین هر فاکتور (AOV):</span>
                  <span className="font-bold text-slate-800">
                    {formatCurrency(pnlMetrics.avgInvoiceValue)}
                  </span>
                </div>
              </div>
            </div>

            {/* Income & Expense Breakdown Rows (The Financial Statement) */}
            <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-6 sm:p-8 space-y-6">
              <h3 className="font-bold text-base text-slate-800 border-b border-slate-100 pb-3">
                ریز محاسبات و تفکیک جریان مالی دوره
              </h3>

              {/* Step 1: Revenue */}
              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between p-4 bg-blue-50/60 rounded-2xl border border-blue-100 gap-2">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center font-bold">
                    +
                  </div>
                  <div>
                    <h4 className="font-bold text-sm text-blue-900">کل درآمد خالص فروش (صندوق و سفارشات)</h4>
                    <p className="text-xs text-blue-700/70">مجموع فروش فاکتورهای تسویه شده پس از کسر تخفیفات</p>
                  </div>
                </div>
                <span className="text-xl font-black text-blue-700">{formatCurrency(pnlMetrics.netSales)}</span>
              </div>

              {/* Step 2: Cost of Goods Sold (Food Cost / COGS) */}
              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between p-4 bg-amber-50/60 rounded-2xl border border-amber-100 gap-2">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-amber-600 text-white flex items-center justify-center font-bold">
                    -
                  </div>
                  <div>
                    <h4 className="font-bold text-sm text-amber-900">بهای تمام‌شده مواد مصرفی (Food Cost / COGS)</h4>
                    <p className="text-xs text-amber-700/70">محاسبه دقیق بر اساس رسپی، وزن و تعداد محصولات فروخته شده ({pnlMetrics.foodCostPercentage.toFixed(1)}٪ از فروش)</p>
                  </div>
                </div>
                <span className="text-xl font-black text-amber-700">- {formatCurrency(pnlMetrics.cogs)}</span>
              </div>

              {/* Intermediate: Gross Profit */}
              <div className="flex items-center justify-between px-4 py-2 border-y border-dashed border-slate-200 text-xs">
                <span className="font-bold text-slate-600">= سود ناخالص (Gross Profit) - حاشیه {pnlMetrics.grossMarginPercentage.toFixed(1)}%:</span>
                <span className="font-black text-sm text-emerald-700">{formatCurrency(pnlMetrics.grossProfit)}</span>
              </div>

              {/* Step 3: Staff Salaries */}
              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between p-4 bg-teal-50/60 rounded-2xl border border-teal-100 gap-2">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-teal-600 text-white flex items-center justify-center font-bold">
                    -
                  </div>
                  <div>
                    <h4 className="font-bold text-sm text-teal-900">حقوق و دستمزد پرسنل</h4>
                    <p className="text-xs text-teal-700/70">مجموع حقوق‌های پرداخت شده در این بازه زمانی</p>
                  </div>
                </div>
                <span className="text-xl font-black text-teal-700">- {formatCurrency(pnlMetrics.laborCosts)}</span>
              </div>

              {/* Step 4: Operating / General Expenses */}
              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between p-4 bg-rose-50/60 rounded-2xl border border-rose-100 gap-2">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-rose-600 text-white flex items-center justify-center font-bold">
                    -
                  </div>
                  <div>
                    <h4 className="font-bold text-sm text-rose-900">سایر هزینه‌های جاری و اداری</h4>
                    <p className="text-xs text-rose-700/70">اجاره بها، قبوض برق و گاز، تبلیغات، تعمیرات، ایاب و ذهاب</p>
                  </div>
                </div>
                <span className="text-xl font-black text-rose-700">- {formatCurrency(pnlMetrics.operatingExpenses)}</span>
              </div>

              {/* Final Net Profit Bar */}
              <div className={`flex flex-col sm:flex-row items-start sm:items-center justify-between p-5 rounded-2xl border gap-2 ${
                pnlMetrics.netProfit >= 0 ? 'bg-emerald-600 text-white border-emerald-700' : 'bg-rose-600 text-white border-rose-700'
              }`}>
                <div>
                  <h4 className="font-black text-base">
                    = سود خالص نهایی (قابل برداشت):
                  </h4>
                  <p className="text-xs opacity-90 mt-0.5">درآمد فروش منهای تمام هزینه‌ها و حقوق‌ها</p>
                </div>
                <span className="text-2xl font-black">{formatCurrency(pnlMetrics.netProfit)}</span>
              </div>

              {/* Independent Stock & Capital Purchases Card */}
              <div className="p-4 bg-purple-50 rounded-2xl border border-purple-200 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 text-purple-900 text-xs">
                <div>
                  <span className="font-bold block text-sm">جمع کل خریدهای انبار در این دوره (خروج نقدینگی / تأمین):</span>
                  <p className="text-purple-700 mt-0.5">خریدهای مواد اولیه دارایی جاری انبار هستند و تا زمان فروش محصول مستقیم وارد سود و زیان نمیشوند.</p>
                </div>
                <span className="text-base font-black font-mono bg-white px-3 py-1.5 rounded-xl border border-purple-300 shrink-0">
                  {formatCurrency(pnlMetrics.totalPurchases)}
                </span>
              </div>

            </div>
          </div>
        )}

        {/* ----------------- SUB-TAB 4: PARTIES & PERSONS ACCOUNT STATEMENT (صورتحساب اشخاص) ----------------- */}
        {activeSubTab === 'parties_report' && (
          <PartyStatementTab />
        )}

        {/* Purchase / Expense Modal */}
        <PurchaseExpenseModal
          isOpen={isPurchaseModalOpen}
          onClose={() => setIsPurchaseModalOpen(false)}
          initialExpense={editingExpense}
          defaultType={purchaseDefaultType}
        />

        {/* Employee Modal */}
        <EmployeeModal
          isOpen={isEmployeeModalOpen}
          onClose={() => setIsEmployeeModalOpen(false)}
          initialEmployee={editingEmployee}
        />

        {/* Salary Payment Modal */}
        <SalaryPaymentModal
          isOpen={isSalaryModalOpen}
          onClose={() => setIsSalaryModalOpen(false)}
          preselectedEmployeeId={selectedEmpForSalary}
        />

        {/* Warehouse Modal */}
        <WarehouseModal
          isOpen={isWarehouseModalOpen}
          onClose={() => setIsWarehouseModalOpen(false)}
          initialWarehouse={editingWarehouse}
        />

        {/* Raw Material Modal */}
        <RawMaterialModal
          isOpen={isMaterialModalOpen}
          onClose={() => setIsMaterialModalOpen(false)}
          initialMaterial={editingMaterial}
        />

        {/* Warehouse Transfer Modal */}
        <WarehouseTransferModal
          isOpen={isTransferModalOpen}
          onClose={() => setIsTransferModalOpen(false)}
          onSuccess={(transferId) => {
            if (transferId) {
              db.warehouseTransfers.get(transferId).then(tr => {
                if (tr) {
                  setSelectedTransferForReceipt(tr);
                  setIsTransferReceiptOpen(true);
                }
              });
            }
          }}
        />

        {/* Transfer Receipt Modal */}
        <TransferReceiptModal
          isOpen={isTransferReceiptOpen}
          onClose={() => setIsTransferReceiptOpen(false)}
          transfer={selectedTransferForReceipt}
        />

        {/* Recipe Modal */}
        <RecipeModal
          isOpen={isRecipeModalOpen}
          onClose={() => setIsRecipeModalOpen(false)}
          initialRecipe={editingRecipe}
          targetMenuItemId={recipeTargetMenuItemId}
        />

        {/* Warehouse Stock Adjust Modal */}
        <WarehouseStockAdjustModal
          isOpen={isStockAdjustModalOpen}
          onClose={() => setIsStockAdjustModalOpen(false)}
          defaultWarehouseId={adjustWhId}
          defaultMaterialId={adjustMatId}
        />

        {/* Bank Account Modal */}
        <BankAccountModal
          isOpen={isBankModalOpen}
          onClose={() => setIsBankModalOpen(false)}
        />

        {/* Cash Box Modal */}
        <CashBoxModal
          isOpen={isCashModalOpen}
          onClose={() => setIsCashModalOpen(false)}
        />

        {/* Cheque Modal */}
        <ChequeModal
          isOpen={isChequeModalOpen}
          onClose={() => setIsChequeModalOpen(false)}
          defaultType={chequeModalDefaultType}
        />

        {/* ChequeBook Modal */}
        <ChequeBookModal
          isOpen={isChequeBookModalOpen}
          onClose={() => setIsChequeBookModalOpen(false)}
        />

        {/* Beginner Accounting Guide & Interactive Glossary Modal */}
        <AccountingBeginnerGuideModal
          isOpen={isBeginnerGuideOpen}
          onClose={() => setIsBeginnerGuideOpen(false)}
          onNavigateToTab={(tab) => setActiveSubTab(tab)}
        />

      </div>
    </div>
  );
}
