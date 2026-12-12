import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { db, BankAccount, CashBox, Customer, generateNextSubscriptionCode } from '../../lib/db';
import { topUpCustomerWallet } from '../../lib/accountingServices';
import { useLiveQuery } from 'dexie-react-hooks';
import { 
  X, CreditCard, Wallet, FileText, ArrowLeftRight, Check,
  AlertCircle, CheckCircle2, DollarSign, Hash,
  UserCheck, Users, Search, PlusCircle, BookOpen, Wifi, Loader2, RefreshCw, ShieldCheck
} from 'lucide-react';
import {
  formatCurrency,
  getCurrencyLabel,
  formatPosCurrency,
  getPosCurrencyLabel,
  getPosCurrencyUnit,
  posNumberToPersianWords,
  posToAccountingAmount,
  isHybridCurrencyMode
} from '../../lib/utils';
import {
  dispatchAmountToBankPos,
  convertAmountToPosRials,
  getPosDriverLabel
} from '../../lib/posTerminalService';
import { isTypingTarget } from '../../lib/keyboardNav';
import { filterCustomersByQuery, normalizePhoneDigits } from '../../lib/networkOrderGuard';
import DatePicker from "react-multi-date-picker";
import persian from "react-date-object/calendars/persian";
import persian_fa from "react-date-object/locales/persian_fa";
import DateObject from "react-date-object";

export interface POSPaymentData {
  method: 'card' | 'cash' | 'cheque' | 'mixed' | 'credit' | 'wallet';
  customerId?: number;
  customerPhone?: string;
  customerName?: string;
  customerSubscriptionCode?: string;
  customerBirthDate?: string;
  customerAddress?: string;
  walletAmount?: number;
  bankAccountId?: number;
  bankAccountName?: string;
  cashBoxId?: number;
  cashBoxName?: string;
  cardAmount?: number;
  cashAmount?: number;
  posTrackingCode?: string;
  chequeNumber?: string;
  chequeDueDate?: Date;
  chequeSayad?: string;
  chequeBankName?: string;
  chequeDrawer?: string;
}

interface POSPaymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  totalAmount: number;
  initialPaymentMethod?: 'card' | 'cash' | 'cheque' | 'mixed' | 'credit' | 'wallet';
  customerId?: number;
  customerPhone?: string;
  customerName?: string;
  customerSubscriptionCode?: string;
  customerAddress?: string;
  requireCustomerPhone?: boolean;
  onConfirm: (paymentData: POSPaymentData) => void;
}

export default function POSPaymentModal({
  isOpen,
  onClose,
  totalAmount,
  initialPaymentMethod,
  customerId: initialCustomerId,
  customerPhone: initialPhone,
  customerName: initialName,
  customerSubscriptionCode: initialSubCode,
  customerAddress: initialAddress,
  requireCustomerPhone = false,
  onConfirm,
}: POSPaymentModalProps) {
  const bankAccounts = useLiveQuery(() => db.bankAccounts.filter(b => b.isActive).toArray()) || [];
  const cashBoxes = useLiveQuery(() => db.cashBoxes.filter(c => c.isActive).toArray()) || [];
  const customers = useLiveQuery(() => db.customers.toArray()) || [];
  const allOrders = useLiveQuery(() => db.orders.toArray()) || [];
  const allWalletTxs = useLiveQuery(() => db.customerWalletTransactions.toArray()) || [];
  const settings = useLiveQuery(() => db.settings.toCollection().first());
  const appCurrency: 'toman' | 'rial' = settings?.posCurrencyUnit
    ? settings.posCurrencyUnit
    : settings?.currencyUnit
    ? (settings.currencyUnit === 'rial' ? 'rial' : 'toman')
    : getPosCurrencyUnit();
  const totalAmountInAccounting = posToAccountingAmount(totalAmount, appCurrency);

  const [method, setMethod] = useState<'card' | 'cash' | 'cheque' | 'mixed' | 'credit' | 'wallet'>('card');
  const [selectedBankId, setSelectedBankId] = useState<number | undefined>(undefined);
  const [selectedCashBoxId, setSelectedCashBoxId] = useState<number | undefined>(undefined);
  const [posTrackingCode, setPosTrackingCode] = useState('');

  // LAN POS Terminal live status
  const [posDispatchStatus, setPosDispatchStatus] = useState<'idle' | 'sending' | 'sent' | 'approved' | 'declined' | 'error'>('idle');
  const [posDispatchMessage, setPosDispatchMessage] = useState<string | null>(null);
  const [posDispatchRial, setPosDispatchRial] = useState<number | null>(null);
  const [posDispatchCardMask, setPosDispatchCardMask] = useState<string | null>(null);
  const openSessionIdRef = useRef(0);
  const lastAutoSentKeyRef = useRef<string>('');
  const posTrackingInputRef = useRef<HTMLInputElement>(null);

  // Customer selection state inside modal
  const [selectedCustomerId, setSelectedCustomerId] = useState<number | undefined>(initialCustomerId);
  const [custPhone, setCustPhone] = useState(initialPhone || '');
  const [custName, setCustName] = useState(initialName || '');
  const [custSubCode, setCustSubCode] = useState(initialSubCode || '');
  const [custBirthDate, setCustBirthDate] = useState('');
  const [custAddress, setCustAddress] = useState(initialAddress || '');
  const [customerSearchQuery, setCustomerSearchQuery] = useState('');
  const [showCustomerList, setShowCustomerList] = useState(false);

  // Quick inline wallet top-up state
  const [showQuickTopUp, setShowQuickTopUp] = useState(false);
  const [topUpAmount, setTopUpAmount] = useState<number>(0);
  const [topUpMethod, setTopUpMethod] = useState<'card' | 'cash'>('card');
  const [isToppingUp, setIsToppingUp] = useState(false);

  // Cash denomination / received
  const [receivedCash, setReceivedCash] = useState<number>(totalAmount);

  // Mixed payment
  const [mixedCardAmount, setMixedCardAmount] = useState<number>(totalAmount);
  const [mixedCashAmount, setMixedCashAmount] = useState<number>(0);

  // Cheque fields
  const [chequeNumber, setChequeNumber] = useState('');
  const [chequeSayad, setChequeSayad] = useState('');
  const [chequeBankName, setChequeBankName] = useState('بانک ملی');
  const [chequeDrawer, setChequeDrawer] = useState(initialName || '');
  const [chequeDueDateObj, setChequeDueDateObj] = useState<DateObject>(new DateObject({ calendar: persian }).add(14, 'days'));
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Find matched customer in database
  const matchedCustomer = useMemo(() => {
    if (selectedCustomerId) {
      const byId = customers.find(c => c.id === selectedCustomerId);
      if (byId) return byId;
    }
    const cleanPhone = normalizePhoneDigits(custPhone);
    const cleanSub = normalizePhoneDigits(custSubCode).toLowerCase();
    if (cleanPhone) {
      const byPhone = customers.find(c => normalizePhoneDigits(c.phone) === cleanPhone);
      if (byPhone) return byPhone;
    }
    if (cleanSub) {
      const bySub = customers.find(
        c => c.subscriptionCode && normalizePhoneDigits(c.subscriptionCode).toLowerCase() === cleanSub
      );
      if (bySub) return bySub;
    }
    return undefined;
  }, [customers, selectedCustomerId, custPhone, custSubCode]);

  // Calculate customer's current credit (نسیه) debt
  const customerCreditDebt = useMemo(() => {
    if (!matchedCustomer) return 0;
    const creditOrdersTotal = allOrders
      .filter(o => o.status === 'paid' && o.paymentMethod === 'credit' && (
        o.customerId === matchedCustomer.id ||
        (o.customerPhone && normalizePhoneDigits(o.customerPhone) === normalizePhoneDigits(matchedCustomer.phone))
      ))
      .reduce((sum, o) => sum + posToAccountingAmount(o.total || 0, o.currencyUnit), 0);

    const creditSettledTotal = allWalletTxs
      .filter(t => t.type === 'credit_settlement' && (
        t.customerId === matchedCustomer.id ||
        (t.customerPhone && normalizePhoneDigits(t.customerPhone) === normalizePhoneDigits(matchedCustomer.phone))
      ))
      .reduce((sum, t) => sum + (t.amount || 0), 0);

    return Math.max(0, creditOrdersTotal - creditSettledTotal);
  }, [matchedCustomer, allOrders, allWalletTxs]);

  const filteredCustomersForSearch = useMemo(() => {
    return filterCustomersByQuery(customers, customerSearchQuery, 20);
  }, [customers, customerSearchQuery]);

  const inlineNameMatches = useMemo(() => {
    if (matchedCustomer || !custName.trim()) return [];
    return filterCustomersByQuery(customers, custName, 5);
  }, [customers, matchedCustomer, custName]);

  useEffect(() => {
    if (isOpen) {
      openSessionIdRef.current += 1;
      lastAutoSentKeyRef.current = '';
      setPosDispatchStatus('idle');
      setPosDispatchMessage(null);
      setPosDispatchRial(null);
      setPosDispatchCardMask(null);

      setMethod(initialPaymentMethod || 'card');
      setPosTrackingCode('');
      setReceivedCash(totalAmount);
      setMixedCardAmount(totalAmount);
      setMixedCashAmount(0);
      setChequeNumber('');
      setChequeSayad('');
      setChequeDrawer(initialName || '');
      setChequeDueDateObj(new DateObject({ calendar: persian }).add(14, 'days'));
      setErrorMsg(null);
      setShowQuickTopUp(false);

      setSelectedCustomerId(initialCustomerId);
      setCustPhone(initialPhone || '');
      setCustName(initialName || '');
      setCustSubCode(initialSubCode || '');
      setCustBirthDate('');
      setCustAddress(initialAddress || '');
      setCustomerSearchQuery('');
      setShowCustomerList(false);

      // Set default POS bank
      const defaultBank = bankAccounts.find(b => b.isDefaultPos) || bankAccounts[0];
      if (defaultBank?.id) setSelectedBankId(defaultBank.id);

      // Set default cash box
      const defaultCash = cashBoxes.find(c => c.isDefault) || cashBoxes[0];
      if (defaultCash?.id) setSelectedCashBoxId(defaultCash.id);
    }
  }, [isOpen, totalAmount, initialPaymentMethod, initialCustomerId, initialPhone, initialName, initialSubCode, initialAddress, bankAccounts.length, cashBoxes.length]);

  // Sync matchedCustomer details when phone/sub/id matches an existing member
  useEffect(() => {
    if (matchedCustomer) {
      if (matchedCustomer.id && selectedCustomerId !== matchedCustomer.id) {
        setSelectedCustomerId(matchedCustomer.id);
      }
      if (matchedCustomer.phone) setCustPhone(matchedCustomer.phone);
      if (matchedCustomer.name) setCustName(matchedCustomer.name);
      if (matchedCustomer.subscriptionCode) setCustSubCode(matchedCustomer.subscriptionCode);
      if (matchedCustomer.birthDate) setCustBirthDate(matchedCustomer.birthDate);
      if (matchedCustomer.address) setCustAddress(matchedCustomer.address);
    }
  }, [matchedCustomer?.id]);

  const selectedBank = bankAccounts.find(b => b.id === selectedBankId);
  const selectedCashBox = cashBoxes.find(c => c.id === selectedCashBoxId);

  const sendAmountToTerminal = useCallback(
    async (bank: BankAccount | undefined, amountToPay: number) => {
      if (!bank || !bank.posEnabled || amountToPay <= 0) return;
      const sessionSnap = openSessionIdRef.current;
      const rials = convertAmountToPosRials(amountToPay, appCurrency, bank.posCurrencyUnit || 'rial');
      setPosDispatchStatus('sending');
      setPosDispatchRial(rials);
      setPosDispatchCardMask(null);
      setPosDispatchMessage(`در حال ارسال مبلغ ${rials.toLocaleString('fa-IR')} ریال به کارتخوان ${bank.bankName}...`);

      try {
        const res = await dispatchAmountToBankPos(
          bank,
          amountToPay,
          `POS-${Date.now().toString().slice(-6)}`,
          appCurrency
        );
        if (openSessionIdRef.current !== sessionSnap) return;
        if (res.trackingCode) {
          setPosTrackingCode(res.trackingCode);
        }
        if (res.cardMask) {
          setPosDispatchCardMask(res.cardMask);
        }
        setPosDispatchStatus(res.status === 'declined' ? 'declined' : res.status === 'approved' ? 'approved' : 'sent');
        setPosDispatchMessage(res.message);
      } catch (err: any) {
        if (openSessionIdRef.current !== sessionSnap) return;
        setPosDispatchStatus('error');
        setPosDispatchMessage(err?.message || 'خطا در برقراری ارتباط با کارتخوان شبکه');
      }
    },
    [appCurrency]
  );

  // Auto-send amount to LAN POS terminal when card method or POS bank is selected
  useEffect(() => {
    if (!isOpen) return;
    if (method !== 'card') return;
    if (!selectedBank || !selectedBank.posEnabled || selectedBank.posAutoSend === false) return;
    if (totalAmount <= 0) return;

    const autoKey = `${openSessionIdRef.current}:${selectedBank.id}:${method}:${totalAmount}`;
    if (lastAutoSentKeyRef.current === autoKey) return;
    lastAutoSentKeyRef.current = autoKey;

    sendAmountToTerminal(selectedBank, totalAmount);
  }, [isOpen, method, selectedBank?.id, selectedBank?.posEnabled, selectedBank?.posAutoSend, totalAmount, sendAmountToTerminal]);

  // Modal keyboard shortcuts (1-6 / Alt+1-6 payment methods, Esc dropdown first)
  useEffect(() => {
    if (!isOpen) return;
    const onModalKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && showCustomerList) {
        e.preventDefault();
        e.stopPropagation();
        setShowCustomerList(false);
        return;
      }

      const methodByDigit: Record<string, 'card' | 'cash' | 'wallet' | 'credit' | 'mixed' | 'cheque'> = {
        '1': 'card',
        '2': 'cash',
        '3': 'wallet',
        '4': 'credit',
        '5': 'mixed',
        '6': 'cheque',
      };

      if (methodByDigit[e.key] && (e.altKey || !isTypingTarget(e.target))) {
        e.preventDefault();
        setMethod(methodByDigit[e.key]);
        setErrorMsg(null);
      }
    };
    window.addEventListener('keydown', onModalKeyDown, true);
    return () => window.removeEventListener('keydown', onModalKeyDown, true);
  }, [isOpen, showCustomerList]);

  if (!isOpen) return null;

  // Handle mixed payment change
  const handleMixedCardChange = (cardVal: number) => {
    const validCard = Math.max(0, Math.min(totalAmount, cardVal));
    setMixedCardAmount(validCard);
    setMixedCashAmount(totalAmount - validCard);
  };

  const changeReturnAmount = Math.max(0, (receivedCash || 0) - totalAmount);

  const handleSelectCustomer = (c: Customer) => {
    setSelectedCustomerId(c.id);
    setCustPhone(c.phone || '');
    setCustName(c.name || '');
    setCustSubCode(c.subscriptionCode || '');
    setCustBirthDate(c.birthDate || '');
    setCustAddress(c.address || '');
    setShowCustomerList(false);
    setCustomerSearchQuery('');
    setErrorMsg(null);
  };

  const handleClearCustomer = () => {
    setSelectedCustomerId(undefined);
    setCustPhone('');
    setCustName('');
    setCustSubCode('');
    setCustBirthDate('');
    setCustAddress('');
    setCustomerSearchQuery('');
    setShowCustomerList(false);
    setShowQuickTopUp(false);
    setErrorMsg(null);
  };

  const handleQuickWalletTopUp = async () => {
    if (!custPhone.trim()) {
      setErrorMsg('ابتدا شماره موبایل مشتری را وارد یا از لیست انتخاب کنید.');
      return;
    }
    if (topUpAmount <= 0) {
      setErrorMsg('مبلغ شارژ کیف پول باید بیشتر از صفر باشد.');
      return;
    }

    setIsToppingUp(true);
    setErrorMsg(null);
    try {
      let targetCustomerId = matchedCustomer?.id;
      if (!targetCustomerId) {
        const autoSub = custSubCode.trim() || await generateNextSubscriptionCode();
        targetCustomerId = await db.customers.add({
          phone: custPhone.trim(),
          name: custName.trim() || 'مشتری باشگاه',
          subscriptionCode: autoSub,
          birthDate: custBirthDate.trim() || undefined,
          address: custAddress.trim() || '',
          walletBalance: 0,
          tier: 'bronze',
          createdAt: new Date()
        }) as number;
      }

      await topUpCustomerWallet({
        customerId: targetCustomerId,
        amount: topUpAmount,
        paymentMethod: topUpMethod,
        bankAccountId: topUpMethod === 'card' ? selectedBankId : undefined,
        cashBoxId: topUpMethod === 'cash' ? selectedCashBoxId : undefined,
        description: `شارژ سریع کیف پول در صندوق فروش`
      });

      setShowQuickTopUp(false);
      setTopUpAmount(0);
    } catch (err: any) {
      setErrorMsg(err?.message || 'خطا در شارژ کیف پول.');
    } finally {
      setIsToppingUp(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (method === 'wallet' || method === 'credit') {
      if (!custPhone.trim() && !matchedCustomer) {
        setErrorMsg(`برای تسویه از طریق «${method === 'wallet' ? 'کیف پول' : 'نسیه به حساب مشتری'}»، وارد کردن شماره موبایل یا انتخاب مشتری از باشگاه الزامی است.`);
        return;
      }
    } else if (requireCustomerPhone && !custPhone.trim() && !matchedCustomer) {
      setErrorMsg('بر اساس تنظیمات فروشگاه، وارد کردن شماره موبایل مشتری یا انتخاب عضو باشگاه الزامی است.');
      return;
    }

    if (method === 'wallet') {
      const currentBal = matchedCustomer?.walletBalance || 0;
      if (currentBal < totalAmountInAccounting) {
        const shortage = totalAmountInAccounting - currentBal;
        setErrorMsg(`موجودی کیف پول مشتری (${formatCurrency(currentBal)}) کمتر از مبلغ فاکتور (${formatCurrency(totalAmountInAccounting)}) است. کمبود: ${formatCurrency(shortage)}. می‌توانید با دکمه «شارژ فوری کیف پول» در همین پنجره کیف پول را شارژ کنید یا روش «نسیه» را انتخاب نمایید.`);
        setTopUpAmount(shortage);
        setShowQuickTopUp(true);
        return;
      }
    }

    const finalPhone = custPhone.trim() || matchedCustomer?.phone?.trim() || '';
    const finalSubCode =
      custSubCode.trim() ||
      matchedCustomer?.subscriptionCode?.trim() ||
      (finalPhone ? await generateNextSubscriptionCode() : undefined);

    const data: POSPaymentData = {
      method,
      customerId: matchedCustomer?.id ?? selectedCustomerId,
      customerPhone: finalPhone || undefined,
      customerName: custName.trim() || matchedCustomer?.name || undefined,
      customerSubscriptionCode: finalSubCode,
      customerBirthDate: custBirthDate.trim() || matchedCustomer?.birthDate || undefined,
      customerAddress: custAddress.trim() || matchedCustomer?.address || undefined,
      walletAmount: method === 'wallet' ? totalAmount : undefined,
      bankAccountId: (method === 'card' || method === 'mixed') ? selectedBankId : undefined,
      bankAccountName: selectedBank?.bankName,
      cashBoxId: (method === 'cash' || method === 'mixed') ? selectedCashBoxId : undefined,
      cashBoxName: selectedCashBox?.name,
      cardAmount: method === 'card' ? totalAmount : (method === 'mixed' ? mixedCardAmount : undefined),
      cashAmount: method === 'cash' ? totalAmount : (method === 'mixed' ? mixedCashAmount : undefined),
      posTrackingCode: posTrackingCode.trim() || undefined,
      chequeNumber: method === 'cheque' ? chequeNumber.trim() : undefined,
      chequeSayad: method === 'cheque' ? chequeSayad.trim() : undefined,
      chequeBankName: method === 'cheque' ? chequeBankName : undefined,
      chequeDrawer: method === 'cheque' ? (chequeDrawer.trim() || custName || 'مشتری') : undefined,
      chequeDueDate: method === 'cheque' && chequeDueDateObj ? chequeDueDateObj.toDate() : undefined,
    };

    onConfirm(data);
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-2.5 sm:p-6 bg-slate-900/60 backdrop-blur-xs overflow-hidden" dir="rtl">
      <div className="bg-white rounded-3xl max-w-xl w-full max-h-[88dvh] sm:max-h-[90dvh] flex flex-col p-4 sm:p-6 shadow-2xl border border-slate-100 relative overflow-hidden">
        <button
          type="button"
          data-kbd-close="true"
          onClick={onClose}
          className="absolute left-4 top-4 p-2 rounded-xl text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer z-10"
        >
          <X size={20} />
        </button>

        {/* Total Header */}
        <div className="text-center mb-3 pb-3 border-b border-slate-100 shrink-0">
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg bg-blue-50 border border-blue-200 text-blue-700 text-[11px] font-bold mb-1.5">
            <span>نوع عملیات: فاکتور فروش (پیش‌فرض)</span>
          </div>
          <span className="text-xs font-bold text-slate-400 block mb-0.5">مبلغ قابل تسویه فاکتور فروش</span>
          <div className="text-2xl sm:text-3xl font-black font-mono text-[#007AFF]">
            {formatPosCurrency(totalAmount, appCurrency)}
          </div>
          <div className="text-xs text-slate-500 font-medium mt-1">
            ({posNumberToPersianWords(totalAmount, appCurrency)})
          </div>
          {(isHybridCurrencyMode() || totalAmountInAccounting !== totalAmount) && (
            <div className="mt-1.5 inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-bold">
              <span>ثبت خودکار در حسابداری و بانک:</span>
              <span className="font-mono">{formatCurrency(totalAmountInAccounting)}</span>
            </div>
          )}
        </div>

        <div className="flex-1 overflow-y-auto pl-1 -ml-1">

        {errorMsg && (
          <div className="mb-4 p-3 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-xs font-semibold flex items-start gap-2 animate-in fade-in">
            <AlertCircle size={16} className="shrink-0 mt-0.5 text-red-500" />
            <span className="leading-relaxed">{errorMsg}</span>
          </div>
        )}

        {/* Payment Methods Tabs (6 Methods including Wallet & Credit) */}
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5 p-1.5 bg-slate-100 rounded-2xl mb-4">
          <button
            type="button"
            onClick={() => { setMethod('card'); setErrorMsg(null); }}
            className={`py-2 px-1 rounded-xl text-[11px] font-bold transition-all flex flex-col items-center gap-1 cursor-pointer ${
              method === 'card' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <CreditCard size={16} />
            <span>کارتخوان</span>
          </button>

          <button
            type="button"
            onClick={() => { setMethod('cash'); setErrorMsg(null); }}
            className={`py-2 px-1 rounded-xl text-[11px] font-bold transition-all flex flex-col items-center gap-1 cursor-pointer ${
              method === 'cash' ? 'bg-white text-emerald-600 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <DollarSign size={16} />
            <span>نقدی</span>
          </button>

          <button
            type="button"
            onClick={() => { setMethod('wallet'); setErrorMsg(null); }}
            className={`py-2 px-1 rounded-xl text-[11px] font-bold transition-all flex flex-col items-center gap-1 cursor-pointer ${
              method === 'wallet' ? 'bg-white text-purple-600 shadow-sm ring-1 ring-purple-200' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Wallet size={16} />
            <span>کیف پول مشتری</span>
          </button>

          <button
            type="button"
            onClick={() => { setMethod('credit'); setErrorMsg(null); }}
            className={`py-2 px-1 rounded-xl text-[11px] font-bold transition-all flex flex-col items-center gap-1 cursor-pointer ${
              method === 'credit' ? 'bg-white text-rose-600 shadow-sm ring-1 ring-rose-200' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <BookOpen size={16} />
            <span>حساب باشگاه (بدهی)</span>
          </button>

          <button
            type="button"
            onClick={() => { setMethod('mixed'); setErrorMsg(null); }}
            className={`py-2 px-1 rounded-xl text-[11px] font-bold transition-all flex flex-col items-center gap-1 cursor-pointer ${
              method === 'mixed' ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <ArrowLeftRight size={16} />
            <span>ترکیبی</span>
          </button>

          <button
            type="button"
            onClick={() => { setMethod('cheque'); setErrorMsg(null); }}
            className={`py-2 px-1 rounded-xl text-[11px] font-bold transition-all flex flex-col items-center gap-1 cursor-pointer ${
              method === 'cheque' ? 'bg-white text-amber-600 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileText size={16} />
            <span>چک صیادی</span>
          </button>
        </div>

        {/* Customer Club Quick Banner / Selector & Optional Buyer Details */}
        <div className={`mb-4 p-3.5 rounded-2xl border transition-all ${
          method === 'wallet'
            ? 'bg-purple-50/70 border-purple-200'
            : method === 'credit'
            ? 'bg-rose-50/70 border-rose-200'
            : 'bg-slate-50 border-slate-200/80'
        }`}>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
            <div className="flex items-center gap-1.5">
              <UserCheck size={15} className={method === 'wallet' ? 'text-purple-600' : method === 'credit' ? 'text-rose-600' : 'text-blue-600'} />
              <span className="text-xs font-bold text-slate-800">
                مشخصات خریدار و انتخاب از باشگاه مشتریان
              </span>
              {(method === 'wallet' || method === 'credit' || requireCustomerPhone) ? (
                <span className="text-[10px] font-bold text-rose-600 bg-rose-100 px-1.5 py-0.5 rounded">الزامی</span>
              ) : (
                <span className="text-[10px] font-bold text-slate-500 bg-white border border-slate-200 px-1.5 py-0.5 rounded">اختیاری</span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              {(selectedCustomerId || custPhone.trim() || custName.trim() || custSubCode.trim()) && (
                <button
                  type="button"
                  onClick={handleClearCustomer}
                  className="min-h-[34px] text-[11px] font-bold text-slate-600 hover:text-rose-600 bg-white px-2.5 py-1 rounded-lg border border-slate-200 shadow-2xs flex items-center gap-1 cursor-pointer"
                >
                  <X size={12} />
                  <span>پاک کردن</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowCustomerList(prev => !prev)}
                className={`min-h-[34px] text-[11px] font-bold px-2.5 py-1 rounded-lg border shadow-2xs flex items-center gap-1 cursor-pointer transition-colors ${
                  showCustomerList
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-white text-blue-600 hover:text-blue-700 border-blue-200'
                }`}
              >
                <Users size={12} />
                <span>{showCustomerList ? 'بستن لیست اعضا' : `باشگاه مشتریان (${customers.length})`}</span>
              </button>
            </div>
          </div>

          {/* Always-visible Customer Club Quick Search */}
          <div className="relative mb-2.5">
            <Search size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
            <input
              type="text"
              value={customerSearchQuery}
              onChange={e => {
                setCustomerSearchQuery(e.target.value);
                if (e.target.value.trim() && !showCustomerList) {
                  setShowCustomerList(true);
                }
              }}
              onFocus={() => {
                if (customers.length > 0 && !showCustomerList && customerSearchQuery.trim()) {
                  setShowCustomerList(true);
                }
              }}
              placeholder="جستجوی سریع عضو باشگاه با نام، کد اشتراک یا شماره موبایل..."
              className="w-full min-h-[40px] pr-9 pl-3 py-2 rounded-xl border border-slate-200 bg-white text-xs outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15"
            />
          </div>

          {/* Searchable Customer Club Dropdown */}
          {(showCustomerList || customerSearchQuery.trim().length > 0) && (
            <div className="mb-3 p-2 bg-white rounded-xl border border-blue-200 shadow-md space-y-1.5 animate-in fade-in">
              <div className="flex items-center justify-between px-1.5 text-[10px] font-bold text-slate-500">
                <span>
                  {customerSearchQuery.trim()
                    ? `نتایج جستجو (${filteredCustomersForSearch.length} عضو)`
                    : `لیست اعضای باشگاه مشتریان (${customers.length} عضو)`}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setShowCustomerList(false);
                    setCustomerSearchQuery('');
                  }}
                  className="text-blue-600 hover:underline cursor-pointer"
                >
                  بستن
                </button>
              </div>
              <div className="max-h-44 overflow-y-auto divide-y divide-slate-100">
                {filteredCustomersForSearch.map(c => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => handleSelectCustomer(c)}
                    className={`w-full min-h-[44px] text-right py-2 px-2.5 hover:bg-blue-50/70 rounded-lg transition-colors flex items-center justify-between gap-2 cursor-pointer ${
                      matchedCustomer?.id === c.id ? 'bg-blue-50 ring-1 ring-blue-300' : ''
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-xs text-slate-800 flex items-center gap-1.5 flex-wrap">
                        <span className="truncate">{c.name || 'مشتری بدون نام'}</span>
                        {c.subscriptionCode && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-mono text-[10px]">
                            کد: {c.subscriptionCode}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 font-mono" dir="ltr">{c.phone}</div>
                    </div>
                    <div className="text-left shrink-0">
                      <span className="text-[10px] text-slate-400 block">موجودی کیف پول:</span>
                      <span className="font-mono font-bold text-xs text-purple-600">{formatCurrency(c.walletBalance || 0)}</span>
                    </div>
                  </button>
                ))}
                {filteredCustomersForSearch.length === 0 && (
                  <div className="py-3 text-center text-xs text-slate-400">عضوی با این مشخصات در باشگاه یافت نشد.</div>
                )}
              </div>
            </div>
          )}

          {/* Buyer Inputs: Optional Phone, Optional Name, Subscription Code */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div>
              <label className="block text-[10px] font-bold text-slate-600 mb-1">
                نام مشتری {!requireCustomerPhone && method !== 'wallet' && method !== 'credit' ? '(اختیاری)' : ''}
              </label>
              <input
                type="text"
                value={custName}
                onChange={e => {
                  setCustName(e.target.value);
                  if (matchedCustomer && e.target.value !== (matchedCustomer.name || '')) {
                    setSelectedCustomerId(undefined);
                  }
                }}
                placeholder="مثلاً: هلیا، آقای رضایی..."
                className="w-full min-h-[40px] px-2.5 py-2 rounded-xl border border-slate-200 bg-white text-xs outline-none focus:border-blue-500"
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold text-slate-600 mb-1">
                شماره مشتری / موبایل {(requireCustomerPhone || method === 'wallet' || method === 'credit') ? '*' : '(اختیاری)'}
              </label>
              <input
                type="tel"
                dir="ltr"
                value={custPhone}
                onChange={e => {
                  setCustPhone(e.target.value);
                  setSelectedCustomerId(undefined);
                }}
                placeholder="0912..."
                className="w-full min-h-[40px] px-2.5 py-2 rounded-xl border border-slate-200 bg-white text-xs font-mono text-left outline-none focus:border-blue-500"
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold text-slate-600 mb-1">کد اشتراک باشگاه (اختیاری)</label>
              <input
                type="text"
                dir="ltr"
                value={custSubCode}
                onChange={e => {
                  setCustSubCode(e.target.value);
                  setSelectedCustomerId(undefined);
                }}
                placeholder="کد اشتراک (اختیاری)"
                className="w-full min-h-[40px] px-2.5 py-2 rounded-xl border border-slate-200 bg-white text-xs font-mono text-left outline-none focus:border-blue-500"
                title="کد اشتراک باشگاه مشتریان"
              />
            </div>
          </div>

          {/* 1-tap Club Suggestion Chips when typing Name directly */}
          {inlineNameMatches.length > 0 && (
            <div className="mt-2 flex items-center gap-1.5 flex-wrap">
              <span className="text-[10px] font-bold text-blue-700">مشتریان مشابه در باشگاه:</span>
              {inlineNameMatches.map(c => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => handleSelectCustomer(c)}
                  className="px-2 py-1 rounded-lg bg-white hover:bg-blue-50 border border-blue-200 text-[11px] font-bold text-slate-700 flex items-center gap-1 cursor-pointer transition-colors"
                >
                  <span>{c.name || c.phone}</span>
                  {c.subscriptionCode && (
                    <span className="font-mono text-[10px] text-amber-700">({c.subscriptionCode})</span>
                  )}
                </button>
              ))}
            </div>
          )}

          {/* Live Customer Wallet & Credit Summary */}
          {matchedCustomer ? (
            <div className="mt-2.5 pt-2.5 border-t border-slate-200/80 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-3">
                <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                  عضو باشگاه: {matchedCustomer.name || matchedCustomer.phone}
                </span>
                <div>
                  <span className="text-slate-500 text-[11px] ml-1">موجودی کیف پول:</span>
                  <span className={`font-mono font-black ${
                    (matchedCustomer.walletBalance || 0) >= totalAmountInAccounting ? 'text-emerald-600' : 'text-purple-600'
                  }`}>
                    {formatCurrency(matchedCustomer.walletBalance || 0)}
                  </span>
                </div>
                <div className="h-3 w-px bg-slate-300" />
                <div>
                  <span className="text-slate-500 text-[11px] ml-1">بدهی نسیه قبلی:</span>
                  <span className={`font-mono font-bold ${customerCreditDebt > 0 ? 'text-rose-600' : 'text-slate-600'}`}>
                    {formatCurrency(customerCreditDebt)}
                  </span>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  setTopUpAmount(
                    Math.max(0, totalAmountInAccounting - (matchedCustomer.walletBalance || 0)) ||
                      (settings?.currencyUnit === 'rial' ? 5000000 : 500000)
                  );
                  setShowQuickTopUp(!showQuickTopUp);
                }}
                className="text-[11px] font-bold text-purple-700 bg-purple-100 hover:bg-purple-200 px-2.5 py-1 rounded-lg flex items-center gap-1 transition-colors cursor-pointer"
              >
                <PlusCircle size={12} />
                <span>شارژ فوری کیف پول</span>
              </button>
            </div>
          ) : custPhone.trim() ? (
            <div className="mt-2 text-[11px] text-emerald-700 font-medium flex items-center justify-between flex-wrap gap-2">
              <span>مشتری جدید (با ثبت فاکتور خودکار در باشگاه ثبت می‌شود)</span>
              <button
                type="button"
                onClick={() => {
                  setTopUpAmount(totalAmountInAccounting);
                  setShowQuickTopUp(!showQuickTopUp);
                }}
                className="text-[11px] font-bold text-purple-700 bg-purple-100 hover:bg-purple-200 px-2 py-0.5 rounded-lg flex items-center gap-1 cursor-pointer"
              >
                <PlusCircle size={11} />
                <span>شارژ اولیه کیف پول</span>
              </button>
            </div>
          ) : null}

          {/* Quick Inline Wallet Top-Up Box */}
          {showQuickTopUp && (
            <div className="mt-3 p-3 bg-white rounded-xl border border-purple-200 shadow-xs space-y-2.5 animate-in fade-in">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-purple-900">شارژ درجا کیف پول مشتری</span>
                <button
                  type="button"
                  onClick={() => setShowQuickTopUp(false)}
                  className="text-slate-400 hover:text-slate-600 text-xs"
                >
                  بستن
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  <label className="block text-[10px] font-bold text-slate-600 mb-0.5">مبلغ شارژ ({getCurrencyLabel()})</label>
                  <input
                    type="number"
                    dir="ltr"
                    value={topUpAmount || ''}
                    onChange={e => setTopUpAmount(Number(e.target.value) || 0)}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-purple-200 text-xs font-mono font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-slate-600 mb-0.5">روش دریافت شارژ</label>
                  <select
                    value={topUpMethod}
                    onChange={e => setTopUpMethod(e.target.value as 'card' | 'cash')}
                    className="w-full px-2 py-1.5 rounded-lg border border-purple-200 text-xs bg-white"
                  >
                    <option value="card">کارتخوان / پوز</option>
                    <option value="cash">نقدی به صندوق</option>
                  </select>
                </div>
                <div className="flex items-end">
                  <button
                    type="button"
                    disabled={isToppingUp}
                    onClick={handleQuickWalletTopUp}
                    className="w-full py-1.5 px-3 rounded-lg bg-purple-600 hover:bg-purple-700 text-white font-bold text-xs transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {isToppingUp ? 'در حال ثبت...' : 'ثبت شارژ کیف پول'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* 1. CARD PAYMENT DETAILS */}
          {method === 'card' && (
            <div className="space-y-3 animate-in fade-in">
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs font-bold text-slate-700">
                    دستگاه کارتخوان / حساب بانکی مقصد
                  </label>
                  <span className="text-[10px] text-slate-400">کلید ۱ تا ۶: تغییر روش • Enter: فیلد بعد • Ctrl+Enter: تایید</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {bankAccounts.map(b => (
                    <button
                      type="button"
                      key={b.id}
                      onClick={() => {
                        setSelectedBankId(b.id);
                        if (b.id !== selectedBankId) {
                          setPosDispatchStatus('idle');
                          setPosDispatchMessage(null);
                        } else if (b.posEnabled) {
                          sendAmountToTerminal(b, totalAmount);
                        }
                      }}
                      className={`p-3 rounded-2xl border-2 transition-all cursor-pointer flex items-center justify-between text-right ${
                        selectedBankId === b.id
                          ? 'border-blue-500 bg-blue-50/60 ring-2 ring-blue-500/20'
                          : 'border-slate-200 hover:border-slate-300 bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <CreditCard size={18} className={selectedBankId === b.id ? 'text-blue-600 shrink-0' : 'text-slate-400 shrink-0'} />
                        <div className="min-w-0">
                          <div className="font-bold text-xs text-slate-800 flex items-center gap-1.5 flex-wrap">
                            <span>{b.bankName}</span>
                            {b.posEnabled && (
                              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded bg-blue-100 text-blue-700 text-[9px] font-bold">
                                <Wifi size={9} />
                                LAN
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-slate-500 truncate">
                            {b.posEnabled
                              ? `${b.posConnectionMode === 'http_bridge' ? 'وب‌سرویس لوکال' : `${b.posIp}:${b.posPort || 1197}`}`
                              : b.accountHolder}
                          </div>
                        </div>
                      </div>
                      {selectedBankId === b.id && <CheckCircle2 size={16} className="text-blue-600 shrink-0" />}
                    </button>
                  ))}
                </div>
              </div>

              {/* LAN POS Terminal Live Auto-Send Panel */}
              {selectedBank?.posEnabled && (
                <div className={`p-3 rounded-2xl border space-y-2 transition-all ${
                  posDispatchStatus === 'approved'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : posDispatchStatus === 'error' || posDispatchStatus === 'declined'
                    ? 'bg-rose-50 border-rose-200 text-rose-900'
                    : posDispatchStatus === 'sending'
                    ? 'bg-blue-50 border-blue-200 text-blue-900'
                    : 'bg-slate-50 border-slate-200 text-slate-800'
                }`}>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-bold min-w-0">
                      {posDispatchStatus === 'sending' ? (
                        <Loader2 size={15} className="animate-spin text-blue-600 shrink-0" />
                      ) : posDispatchStatus === 'approved' || posDispatchStatus === 'sent' ? (
                        <CheckCircle2 size={15} className="text-emerald-600 shrink-0" />
                      ) : posDispatchStatus === 'error' || posDispatchStatus === 'declined' ? (
                        <AlertCircle size={15} className="text-rose-600 shrink-0" />
                      ) : (
                        <Wifi size={15} className="text-blue-600 shrink-0" />
                      )}
                      <span className="truncate">
                        {getPosDriverLabel(selectedBank.posDriver)}
                      </span>
                    </div>

                    <button
                      type="button"
                      data-kbd-skip="true"
                      disabled={posDispatchStatus === 'sending'}
                      onClick={() => sendAmountToTerminal(selectedBank, totalAmount)}
                      className="px-2.5 py-1 rounded-xl bg-white hover:bg-blue-600 hover:text-white border border-blue-200 text-blue-700 text-[11px] font-bold flex items-center gap-1 transition-colors cursor-pointer shrink-0 disabled:opacity-50"
                    >
                      <RefreshCw size={12} className={posDispatchStatus === 'sending' ? 'animate-spin' : ''} />
                      <span>{posDispatchStatus === 'idle' ? 'ارسال به کارتخوان' : 'ارسال مجدد'}</span>
                    </button>
                  </div>

                  {posDispatchMessage && (
                    <p className="text-[11px] font-medium leading-relaxed">{posDispatchMessage}</p>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] opacity-80 pt-0.5">
                    <span>
                      مبلغ ارسالی:{' '}
                      <strong className="font-mono">
                        {(posDispatchRial ?? convertAmountToPosRials(totalAmount, appCurrency, selectedBank.posCurrencyUnit || 'rial')).toLocaleString('fa-IR')} ریال
                      </strong>
                    </span>
                    {posDispatchCardMask && (
                      <span className="font-mono" dir="ltr">Card: {posDispatchCardMask}</span>
                    )}
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  شماره پیگیری دستگاه پوز (اختیاری)
                </label>
                <div className="relative">
                  <input
                    ref={posTrackingInputRef}
                    type="text"
                    value={posTrackingCode}
                    onChange={e => setPosTrackingCode(e.target.value)}
                    placeholder="کد ۶ رقمی روی فیش کارتخوان (در صورت پاسخ دستگاه پر می‌شود)"
                    className="w-full pl-3 pr-8 py-2 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:ring-2 focus:ring-blue-500 outline-none text-xs font-mono"
                    dir="ltr"
                  />
                  <Hash size={14} className="absolute right-2.5 top-2.5 text-slate-400" />
                </div>
              </div>
            </div>
          )}

          {/* 2. CASH PAYMENT DETAILS */}
          {method === 'cash' && (
            <div className="space-y-3 animate-in fade-in">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">صندوق نقدی مقصد</label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {cashBoxes.map(c => (
                    <div
                      key={c.id}
                      onClick={() => setSelectedCashBoxId(c.id)}
                      className={`p-3 rounded-2xl border-2 transition-all cursor-pointer flex items-center justify-between ${
                        selectedCashBoxId === c.id
                          ? 'border-emerald-500 bg-emerald-50/60 ring-2 ring-emerald-500/20'
                          : 'border-slate-200 hover:border-slate-300 bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center gap-2.5">
                        <Wallet size={18} className={selectedCashBoxId === c.id ? 'text-emerald-600' : 'text-slate-400'} />
                        <div>
                          <div className="font-bold text-xs text-slate-800">{c.name}</div>
                          <div className="text-[10px] text-slate-500">مسئول: {c.cashierName}</div>
                        </div>
                      </div>
                      {selectedCashBoxId === c.id && <CheckCircle2 size={16} className="text-emerald-600" />}
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  مبلغ دریافتی از مشتری ({getPosCurrencyLabel()})
                </label>
                <input
                  type="number"
                  value={receivedCash || ''}
                  onChange={e => setReceivedCash(parseFloat(e.target.value) || 0)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:ring-2 focus:ring-emerald-500 outline-none text-sm font-bold font-mono"
                  dir="ltr"
                />
              </div>

              {/* Quick cash shortcut buttons */}
              <div className="flex flex-wrap gap-1.5">
                {[totalAmount, Math.ceil(totalAmount / 100000) * 100000, Math.ceil(totalAmount / 500000) * 500000, 1000000].filter((v, i, a) => v >= totalAmount && a.indexOf(v) === i).map(val => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setReceivedCash(val)}
                    className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-mono font-bold cursor-pointer"
                  >
                    {formatPosCurrency(val, appCurrency)}
                  </button>
                ))}
              </div>

              {changeReturnAmount > 0 && (
                <div className="p-3 bg-emerald-50 rounded-2xl border border-emerald-200 flex items-center justify-between">
                  <span className="text-xs font-bold text-emerald-800">مبلغ بازگشتی به مشتری (باقی‌مانده):</span>
                  <span className="text-sm font-black font-mono text-emerald-700">{formatPosCurrency(changeReturnAmount, appCurrency)}</span>
                </div>
              )}
            </div>
          )}

          {/* 3. CUSTOMER WALLET PAYMENT DETAILS */}
          {method === 'wallet' && (
            <div className="p-4 rounded-2xl bg-purple-50/90 border border-purple-200 space-y-2.5 animate-in fade-in">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-purple-900">کسر مستقیم از کیف پول باشگاه مشتریان</span>
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-purple-200/70 text-purple-900 font-mono">
                  کد اشتراک: {custSubCode || '-'}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2 pt-1">
                <div className="p-2.5 rounded-xl bg-white border border-purple-100">
                  <span className="text-[10px] text-slate-500 block">موجودی فعلی کیف پول:</span>
                  <span className="text-sm font-black font-mono text-purple-700">
                    {formatCurrency(matchedCustomer?.walletBalance || 0)}
                  </span>
                </div>
                <div className="p-2.5 rounded-xl bg-white border border-purple-100">
                  <span className="text-[10px] text-slate-500 block">مانده کیف پول پس از کسر فاکتور:</span>
                  <span className={`text-sm font-black font-mono ${
                    ((matchedCustomer?.walletBalance || 0) - totalAmountInAccounting) >= 0 ? 'text-emerald-600' : 'text-red-600'
                  }`}>
                    {formatCurrency((matchedCustomer?.walletBalance || 0) - totalAmountInAccounting)}
                  </span>
                </div>
              </div>
              <p className="text-[11px] text-purple-800 leading-relaxed">
                با تایید این گزینه، مبلغ <strong>{formatCurrency(totalAmountInAccounting)}</strong>
                {totalAmountInAccounting !== totalAmount ? ` (معادل ${formatPosCurrency(totalAmount, appCurrency)})` : ''} از کیف پول <strong>{custName || custPhone || 'مشتری انتخاب‌شده'}</strong> کسر شده و در صورتحساب باشگاه مشتریان ثبت می‌گردد.
              </p>
            </div>
          )}

          {/* 4. CUSTOMER CREDIT (ON-ACCOUNT / حساب باشگاه و لیست بدهی) PAYMENT DETAILS */}
          {method === 'credit' && (
            <div className="p-4 rounded-2xl bg-rose-50/90 border border-rose-200 space-y-2.5 animate-in fade-in">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-xs font-bold text-rose-900">پرداخت از طریق باشگاه مشتریان (ثبت در لیست بدهی)</span>
                <div className="flex items-center gap-1.5">
                  {matchedCustomer?.isClubApproved ? (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200 inline-flex items-center gap-1">
                      <ShieldCheck size={11} />
                      <span>عضو تایید شده ✓</span>
                    </span>
                  ) : matchedCustomer ? (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                      تایید نشده (ثبت توسط صندوق)
                    </span>
                  ) : null}
                  <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-200/70 text-rose-900 font-mono">
                    کد اشتراک: {custSubCode || '-'}
                  </span>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2 pt-1">
                <div className="p-2.5 rounded-xl bg-white border border-rose-100">
                  <span className="text-[10px] text-slate-500 block">بدهی قبلی در لیست بدهی:</span>
                  <span className="text-sm font-black font-mono text-slate-700">
                    {formatCurrency(customerCreditDebt)}
                  </span>
                </div>
                <div className="p-2.5 rounded-xl bg-white border border-rose-100">
                  <span className="text-[10px] text-slate-500 block">جمع بدهی پس از این فاکتور:</span>
                  <span className="text-sm font-black font-mono text-rose-600">
                    {formatCurrency(customerCreditDebt + totalAmountInAccounting)}
                  </span>
                </div>
              </div>
              <p className="text-[11px] text-rose-800 leading-relaxed">
                این فاکتور بدون دریافت وجه نقد/کارت، در <strong>لیست بدهی و صورتحساب اختصاصی {custName || custPhone || 'مشتری'}</strong> و سرفصل حساب‌های دریافتنی (کد ۱۲۰۱) ثبت خواهد شد.
              </p>
            </div>
          )}

          {/* 5. MIXED PAYMENT DETAILS */}
          {method === 'mixed' && (
            <div className="space-y-3 animate-in fade-in">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-blue-800 mb-1">سهم کارتخوان ({getPosCurrencyLabel()})</label>
                  <input
                    type="number"
                    value={mixedCardAmount || ''}
                    onChange={e => handleMixedCardChange(parseFloat(e.target.value) || 0)}
                    className="w-full px-3 py-2 rounded-xl border border-blue-200 bg-white font-mono font-bold text-xs"
                    dir="ltr"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-emerald-800 mb-1">سهم نقدی ({getPosCurrencyLabel()})</label>
                  <input
                    type="number"
                    value={mixedCashAmount || ''}
                    readOnly
                    className="w-full px-3 py-2 rounded-xl border border-emerald-200 bg-slate-100 font-mono font-bold text-xs text-slate-600"
                    dir="ltr"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 text-xs">
                <div>
                  <label className="block text-[11px] font-medium text-slate-500 mb-1">کارتخوان:</label>
                  <select
                    value={selectedBankId || ''}
                    onChange={e => setSelectedBankId(Number(e.target.value))}
                    className="w-full px-2 py-1.5 rounded-xl border border-slate-200 bg-slate-50 text-xs"
                  >
                    {bankAccounts.map(b => (
                      <option key={b.id} value={b.id}>{b.bankName}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-500 mb-1">صندوق نقدی:</label>
                  <select
                    value={selectedCashBoxId || ''}
                    onChange={e => setSelectedCashBoxId(Number(e.target.value))}
                    className="w-full px-2 py-1.5 rounded-xl border border-slate-200 bg-slate-50 text-xs"
                  >
                    {cashBoxes.map(c => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                </div>
              </div>

              {selectedBank?.posEnabled && mixedCardAmount > 0 && (
                <div className="p-2.5 rounded-xl bg-blue-50 border border-blue-200 flex items-center justify-between gap-2 text-xs">
                  <div className="text-[11px] text-blue-900 font-semibold truncate">
                    {posDispatchMessage || `ارسال سهم کارت (${formatPosCurrency(mixedCardAmount, appCurrency)}) به ${selectedBank.bankName}`}
                  </div>
                  <button
                    type="button"
                    data-kbd-skip="true"
                    disabled={posDispatchStatus === 'sending'}
                    onClick={() => sendAmountToTerminal(selectedBank, mixedCardAmount)}
                    className="px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold flex items-center gap-1 shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    {posDispatchStatus === 'sending' ? <Loader2 size={12} className="animate-spin" /> : <Wifi size={12} />}
                    <span>ارسال به کارتخوان</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* 6. CHEQUE PAYMENT DETAILS */}
          {method === 'cheque' && (
            <div className="space-y-2.5 p-3.5 bg-amber-50/70 rounded-2xl border border-amber-200 animate-in fade-in">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-bold text-amber-900 mb-1">شماره سریال چک *</label>
                  <input
                    type="text"
                    value={chequeNumber}
                    onChange={e => setChequeNumber(e.target.value)}
                    placeholder="مثال: 812903"
                    className="w-full px-2.5 py-1.5 rounded-xl border border-amber-300 bg-white text-xs font-mono font-bold"
                    dir="ltr"
                    required
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-amber-900 mb-1">شناسه صیادی (۱۶ رقم)</label>
                  <input
                    type="text"
                    value={chequeSayad}
                    onChange={e => setChequeSayad(e.target.value.replace(/\D/g, '').slice(0, 16))}
                    placeholder="شناسه ۱۶ رقمی"
                    className="w-full px-2.5 py-1.5 rounded-xl border border-amber-300 bg-white text-xs font-mono"
                    dir="ltr"
                    maxLength={16}
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-bold text-amber-900 mb-1">صادرکننده چک</label>
                  <input
                    type="text"
                    value={chequeDrawer}
                    onChange={e => setChequeDrawer(e.target.value)}
                    placeholder="نام صاحب حساب"
                    className="w-full px-2.5 py-1.5 rounded-xl border border-amber-300 bg-white text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-amber-900 mb-1">تاریخ سررسید چک *</label>
                  <DatePicker
                    value={chequeDueDateObj}
                    onChange={setChequeDueDateObj as any}
                    calendar={persian}
                    locale={persian_fa}
                    calendarPosition="bottom-right"
                    inputClass="w-full px-2.5 py-1.5 rounded-xl border border-amber-300 bg-white text-xs font-bold"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Confirm Button */}
          <div className="pt-3 mt-2 border-t border-slate-100 flex items-center justify-end gap-2.5 sticky bottom-0 bg-white pb-1 z-10">
            <button
              type="button"
              data-kbd-close="true"
              onClick={onClose}
              className="px-5 py-2.5 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
            >
              انصراف (Esc)
            </button>
            <button
              type="submit"
              data-kbd-submit="true"
              className="px-6 py-3 rounded-2xl text-xs font-bold text-white bg-[#007AFF] hover:bg-[#0062cc] transition-all flex items-center gap-2 shadow-lg shadow-blue-500/25 active:scale-95 cursor-pointer"
            >
              <Check size={16} />
              <span>
                {method === 'wallet'
                  ? 'کسر از کیف پول و چاپ فاکتور'
                  : method === 'credit'
                  ? 'ثبت در لیست بدهی باشگاه و چاپ'
                  : 'تأیید پرداخت و چاپ فاکتور'}
              </span>
            </button>
          </div>
        </form>
        </div>
      </div>
    </div>
  );
}

