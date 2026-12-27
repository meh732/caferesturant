import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, RestaurantTable, NetworkOrder, Order, AppSettings, ensureDefaultTables } from '../../lib/db';
import { formatPosCurrency } from '../../lib/utils';
import { 
  QrCode, Plus, Edit2, Trash2, Printer, Download, Copy, Check, 
  Wifi, Tablet, ExternalLink, RefreshCw, Send, CheckCircle2, 
  XCircle, Clock, AlertTriangle, Bell, Search, Layers, X, Smartphone,
  Lock, Eye, User, Crown, Receipt
} from 'lucide-react';
import QRCode from 'qrcode';
import { getNetworkInfo, NetworkInfo, updateNetworkOrderStatus, isLocalhostOrTauri } from '../../lib/networkSync';
import {
  findFinalizedOrderForNetwork,
  isNetworkOrderInvoiced,
  getFinalInvoiceNumber,
  resolveCustomerDetailsForOrder,
  checkNetworkOrderInvoicedInDb,
  CUSTOMER_TIER_LABELS
} from '../../lib/networkOrderGuard';
import { useAuth } from '../../context/AuthContext';
import MobileAppQrModal from '../Common/MobileAppQrModal';
import CustomerClubSummaryCard from '../Common/CustomerClubSummaryCard';
import { printCustomHtml, escapeHtml } from '../../lib/reportExporter';

export default function TablesScreen({
  onLoadOrderToPos
}: {
  onLoadOrderToPos?: (order: NetworkOrder) => void;
}) {
  const { can } = useAuth();
  const tables = useLiveQuery(() => db.restaurantTables.toArray());
  const pendingOrders = useLiveQuery(() => db.networkOrders.orderBy('createdAt').reverse().toArray());
  const allFinalOrders = useLiveQuery(() => db.orders.toArray()) || [];
  const allCustomers = useLiveQuery(() => db.customers.toArray()) || [];
  const settings = useLiveQuery(() => db.settings.toCollection().first());

  const [inspectingNetworkOrder, setInspectingNetworkOrder] = useState<{
    networkOrder: NetworkOrder;
    finalOrder?: Order;
  } | null>(null);

  const [activeSubTab, setActiveSubTab] = useState<'tables' | 'orders' | 'network'>('tables');
  const [activeSectionFilter, setActiveSectionFilter] = useState<string>('all');
  const [networkInfo, setNetworkInfo] = useState<NetworkInfo | null>(null);

  // Table Modal
  const [isTableModalOpen, setIsTableModalOpen] = useState(false);
  const [editingTable, setEditingTable] = useState<RestaurantTable | null>(null);
  const [tableForm, setTableForm] = useState<{
    number: number;
    title: string;
    section: string;
    capacity: number;
    status: 'empty' | 'occupied' | 'reserved' | 'needs_waiter';
  }>({
    number: 1,
    title: 'میز ۱',
    section: 'سالن اصلی',
    capacity: 4,
    status: 'empty'
  });

  // Single QR Code Modal
  const [qrModalTable, setQrModalTable] = useState<RestaurantTable | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedLink, setCopiedLink] = useState(false);

  // Batch Print Preview
  const [isBatchPrintOpen, setIsBatchPrintOpen] = useState(false);
  const [batchQrCodes, setBatchQrCodes] = useState<Record<number, string>>({});

  // Wi-Fi edit states
  const [wifiSsid, setWifiSsid] = useState('');
  const [wifiPassword, setWifiPassword] = useState('');
  const [customServerUrl, setCustomServerUrl] = useState('');
  const [wifiSaved, setWifiSaved] = useState(false);
  const [isMobileAppQrOpen, setIsMobileAppQrOpen] = useState(false);

  // Fetch Network Info
  const refreshNetworkInfo = () => {
    getNetworkInfo(settings?.localServerPort).then(info => {
      setNetworkInfo(info);
    });
  };

  useEffect(() => {
    refreshNetworkInfo();
  }, [settings?.localServerPort]);

  useEffect(() => {
    if (settings) {
      setWifiSsid(settings.wifiSsid || '');
      setWifiPassword(settings.wifiPassword || '');
      setCustomServerUrl(settings.localServerUrl || '');
    }
  }, [settings]);

  // Compute Base URL for QR codes
  const baseMenuUrl = useMemo(() => {
    if (customServerUrl.trim()) {
      let url = customServerUrl.trim().replace(/\/$/, '');
      if (!url.startsWith('http://') && !url.startsWith('https://')) {
        url = `http://${url}`;
      }
      return url;
    }
    const port = settings?.localServerPort || networkInfo?.port || 3000;
    const validIps = (networkInfo?.localIps || []).filter(
      ip => !ip.startsWith('127.') && ip !== '0.0.0.0' && !ip.startsWith('169.254.') && !ip.startsWith('192.168.56.') && !ip.includes('localhost')
    );
    const savedIp = typeof window !== 'undefined' ? localStorage.getItem('arka_lan_ip') : null;
    const ip = validIps.length > 0 
      ? validIps[0] 
      : (savedIp && !savedIp.startsWith('192.168.56.') ? savedIp : '192.168.1.100');

    const hostname = window.location.hostname;
    if (hostname && !isLocalhostOrTauri(hostname) && hostname.includes('.')) {
      return window.location.origin + window.location.pathname.replace(/\/$/, '');
    }

    return `http://${ip}:${port}`;
  }, [networkInfo, customServerUrl, settings]);

  // Generate QR Data URL when single QR modal opens
  useEffect(() => {
    if (qrModalTable) {
      const url = `${baseMenuUrl}?mode=menu&table=${qrModalTable.number}`;
      QRCode.toDataURL(url, {
        width: 320,
        margin: 2,
        color: {
          dark: '#0f172a',
          light: '#ffffff'
        }
      }).then(dataUrl => {
        setQrDataUrl(dataUrl);
      }).catch(err => {
        console.error('QR generation error', err);
      });
    }
  }, [qrModalTable, baseMenuUrl]);

  // Generate Batch QR codes when batch modal opens
  useEffect(() => {
    if (isBatchPrintOpen && tables) {
      const promises = tables.map(tbl => {
        const url = `${baseMenuUrl}?mode=menu&table=${tbl.number}`;
        return QRCode.toDataURL(url, {
          width: 250,
          margin: 1,
          color: { dark: '#0f172a', light: '#ffffff' }
        }).then(dataUrl => ({ number: tbl.number, dataUrl }));
      });

      Promise.all(promises).then(results => {
        const map: Record<number, string> = {};
        results.forEach(r => { map[r.number] = r.dataUrl; });
        setBatchQrCodes(map);
      });
    }
  }, [isBatchPrintOpen, tables, baseMenuUrl]);

  // Sections
  const sections = useMemo(() => {
    if (!tables) return [];
    const set = new Set<string>();
    tables.forEach(t => {
      if (t.section) set.add(t.section);
    });
    return Array.from(set);
  }, [tables]);

  const filteredTables = useMemo(() => {
    if (!tables) return [];
    if (activeSectionFilter === 'all') return tables;
    return tables.filter(t => t.section === activeSectionFilter);
  }, [tables, activeSectionFilter]);

  const pendingOrdersCount = useMemo(() => {
    return (
      pendingOrders?.filter(
        o => o.status === 'pending' && !isNetworkOrderInvoiced(o, findFinalizedOrderForNetwork(o, allFinalOrders))
      ).length || 0
    );
  }, [pendingOrders, allFinalOrders]);

  // Open add table
  const handleOpenAddTable = () => {
    setEditingTable(null);
    const nextNum = tables && tables.length > 0 ? Math.max(...tables.map(t => t.number)) + 1 : 1;
    setTableForm({
      number: nextNum,
      title: `میز ${nextNum}`,
      section: 'سالن اصلی',
      capacity: 4,
      status: 'empty'
    });
    setIsTableModalOpen(true);
  };

  // Open edit table
  const handleOpenEditTable = (table: RestaurantTable) => {
    setEditingTable(table);
    setTableForm({
      number: table.number,
      title: table.title,
      section: table.section || 'سالن اصلی',
      capacity: table.capacity || 4,
      status: table.status || 'empty'
    });
    setIsTableModalOpen(true);
  };

  const handleSaveTable = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tableForm.title.trim() || tableForm.number <= 0) return;

    if (editingTable?.id) {
      await db.restaurantTables.update(editingTable.id, {
        number: tableForm.number,
        title: tableForm.title.trim(),
        section: tableForm.section.trim(),
        capacity: Number(tableForm.capacity),
        status: tableForm.status
      });
    } else {
      await db.restaurantTables.add({
        number: tableForm.number,
        title: tableForm.title.trim(),
        section: tableForm.section.trim(),
        capacity: Number(tableForm.capacity),
        status: tableForm.status,
        createdAt: new Date()
      });
    }

    setIsTableModalOpen(false);
  };

  const handleDeleteTable = async (id?: number) => {
    if (!id) return;
    if (window.confirm('آیا از حذف این میز اطمینان دارید؟')) {
      await db.restaurantTables.delete(id);
    }
  };

  const handleSaveWifi = async () => {
    if (settings?.id) {
      await db.settings.update(settings.id, {
        wifiSsid: wifiSsid.trim(),
        wifiPassword: wifiPassword.trim(),
        localServerUrl: customServerUrl.trim()
      });
      setWifiSaved(true);
      setTimeout(() => setWifiSaved(false), 3000);
    }
  };

  const handleCopyLink = (tableNum: number) => {
    const url = `${baseMenuUrl}?mode=menu&table=${tableNum}`;
    navigator.clipboard.writeText(url);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2500);
  };

  const handleDownloadQr = (tableNum: number) => {
    if (!qrDataUrl) return;
    const a = document.createElement('a');
    a.href = qrDataUrl;
    a.download = `QR-Table-${tableNum}.png`;
    a.click();
  };

  const handleAcceptOrder = async (order: NetworkOrder) => {
    // Hard anti-double-invoicing guard: NEVER open an already-invoiced order into POS
    const check = await checkNetworkOrderInvoicedInDb(order.tempId, order.id);
    if (check.alreadyInvoiced) {
      setInspectingNetworkOrder({
        networkOrder: check.networkOrder || order,
        finalOrder: check.finalOrder
      });
      return;
    }
    if (onLoadOrderToPos) {
      onLoadOrderToPos(order);
    } else if (order.id || order.tempId) {
      await updateNetworkOrderStatus(order.id || 0, order.tempId, 'accepted');
    }
  };

  const handleRejectOrder = async (order: NetworkOrder) => {
    const check = await checkNetworkOrderInvoicedInDb(order.tempId, order.id);
    if (check.alreadyInvoiced) {
      setInspectingNetworkOrder({
        networkOrder: check.networkOrder || order,
        finalOrder: check.finalOrder
      });
      return;
    }
    if (order.id || order.tempId) {
      await updateNetworkOrderStatus(order.id || 0, order.tempId, 'rejected');
    }
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col h-full bg-[#F5F5F7] overflow-hidden font-sans" dir="rtl">
      
      {/* Top Header Bar - Apple Glass */}
      <header className="bg-white/80 backdrop-blur-xl border-b border-black/[0.06] px-3.5 py-2.5 sm:px-5 sm:py-3.5 flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2.5 sm:gap-3 shadow-2xs shrink-0">
        <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
          <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-2xl bg-gradient-to-tr from-[#007AFF] to-[#30B0C7] text-white flex items-center justify-center shadow-xs shrink-0">
            <QrCode size={18} />
          </div>
          <div className="min-w-0">
            <h1 className="text-sm sm:text-base font-semibold text-neutral-900 tracking-tight truncate">مدیریت میزها، بارکد و سفارشات شبکه</h1>
            <p className="hidden sm:block text-xs text-neutral-500 font-normal">ساخت بارکد QR منو، سفارش‌گیری تبلت گارسون و اتصال به کامپیوتر صندوق</p>
          </div>
        </div>

        {/* Sub-tab Navigation - Cupertino Segmented */}
        <div className="flex items-center w-full sm:w-auto overflow-x-auto scrollbar-none p-1 bg-black/[0.05] rounded-xl border border-black/[0.04] text-xs font-semibold gap-0.5">
          <button
            onClick={() => setActiveSubTab('tables')}
            className={`shrink-0 whitespace-nowrap flex-1 sm:flex-initial px-3 sm:px-3.5 py-1.5 min-h-[34px] rounded-lg transition-all duration-150 cursor-pointer active:scale-95 ${
              activeSubTab === 'tables'
                ? 'bg-white text-neutral-900 shadow-[0_1px_3px_rgba(0,0,0,0.08),0_1px_2px_rgba(0,0,0,0.04)] font-semibold'
                : 'text-neutral-500 hover:text-neutral-800 font-medium'
            }`}
          >
            میزها ({tables?.length || 0})
          </button>

          <button
            onClick={() => setActiveSubTab('orders')}
            className={`shrink-0 whitespace-nowrap flex-1 sm:flex-initial justify-center px-3 sm:px-3.5 py-1.5 min-h-[34px] rounded-lg transition-all duration-150 cursor-pointer relative flex items-center gap-1.5 active:scale-95 ${
              activeSubTab === 'orders'
                ? 'bg-white text-neutral-900 shadow-[0_1px_3px_rgba(0,0,0,0.08),0_1px_2px_rgba(0,0,0,0.04)] font-semibold'
                : 'text-neutral-500 hover:text-neutral-800 font-medium'
            }`}
          >
            <span>سفارشات شبکه</span>
            {pendingOrdersCount > 0 && (
              <span className="w-5 h-5 rounded-full bg-[#FF3B30] text-white text-[11px] font-bold flex items-center justify-center animate-pulse shadow-xs">
                {pendingOrdersCount}
              </span>
            )}
          </button>

          <button
            onClick={() => setActiveSubTab('network')}
            className={`shrink-0 whitespace-nowrap flex-1 sm:flex-initial px-3 sm:px-3.5 py-1.5 min-h-[34px] rounded-lg transition-all duration-150 cursor-pointer active:scale-95 ${
              activeSubTab === 'network'
                ? 'bg-white text-neutral-900 shadow-[0_1px_3px_rgba(0,0,0,0.08),0_1px_2px_rgba(0,0,0,0.04)] font-semibold'
                : 'text-neutral-500 hover:text-neutral-800 font-medium'
            }`}
          >
            اتصال تبلت
          </button>
        </div>
      </header>

      {/* SUB-TAB 1: TABLES & QR CODES */}
      {activeSubTab === 'tables' && (
        <div className="flex-1 min-h-0 flex flex-col p-3 sm:p-4 md:p-6 overflow-hidden">
          
          {/* Action Row */}
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4 shrink-0">
            {/* Sections filter */}
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
              <button
                onClick={() => setActiveSectionFilter('all')}
                className={`px-3.5 py-1.5 rounded-full text-xs transition-all duration-150 cursor-pointer active:scale-95 ${
                  activeSectionFilter === 'all'
                    ? 'bg-[#007AFF] text-white font-semibold shadow-[0_2px_8px_rgba(0,122,255,0.25)]'
                    : 'bg-white/80 border border-black/[0.06] text-neutral-600 hover:bg-neutral-100 font-medium'
                }`}
              >
                همه ({tables?.length || 0})
              </button>
              {sections.map(sec => (
                <button
                  key={sec}
                  onClick={() => setActiveSectionFilter(sec)}
                  className={`px-3.5 py-1.5 rounded-full text-xs transition-all duration-150 cursor-pointer active:scale-95 ${
                    activeSectionFilter === sec
                      ? 'bg-[#007AFF] text-white font-semibold shadow-[0_2px_8px_rgba(0,122,255,0.25)]'
                      : 'bg-white/80 border border-black/[0.06] text-neutral-600 hover:bg-neutral-100 font-medium'
                  }`}
                >
                  {sec}
                </button>
              ))}
            </div>

            {/* Print all & Add table */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => setIsMobileAppQrOpen(true)}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-black/[0.03] hover:bg-black/[0.06] text-neutral-800 border border-black/[0.05] text-xs font-medium shadow-2xs transition-all cursor-pointer active:scale-[0.98]"
                title="نمایش کیوآر اختصاصی اتصال گوشی به کل برنامه و PWA"
              >
                <Smartphone size={14} className="text-[#007AFF]" />
                <span>کیوآر اتصال گوشی (PWA)</span>
              </button>

              <button
                onClick={() => setIsBatchPrintOpen(true)}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-neutral-900 hover:bg-black text-white text-xs font-semibold shadow-xs transition-all cursor-pointer active:scale-[0.98]"
              >
                <Printer size={14} />
                <span>چاپ گروهی بارکد میزها (A4)</span>
              </button>

              {can('tables_manage') && (
                <button
                  onClick={handleOpenAddTable}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#007AFF] hover:bg-[#0062cc] text-white text-xs font-semibold shadow-[0_2px_8px_rgba(0,122,255,0.3)] transition-all cursor-pointer active:scale-[0.98]"
                >
                  <Plus size={15} />
                  <span>افزودن میز جدید</span>
                </button>
              )}
            </div>
          </div>

          {/* Tables Grid */}
          <div className="flex-1 min-h-0 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3.5 sm:gap-4 pb-8 scrollbar-none">
            {filteredTables.map(tbl => {
              const isOccupied = tbl.status === 'occupied';
              const needsWaiter = tbl.status === 'needs_waiter';
              const isReserved = tbl.status === 'reserved';

              let statusBadge = { text: 'میز خالی', bg: 'bg-[#34C759]/10 text-[#34C759] border-[#34C759]/20' };
              if (needsWaiter) {
                statusBadge = { text: 'فراخوانی گارسون!', bg: 'bg-[#FF3B30] text-white border-[#FF3B30] font-bold animate-pulse' };
              } else if (isOccupied) {
                statusBadge = { text: 'مشغول', bg: 'bg-[#FF9500]/10 text-[#FF9500] border-[#FF9500]/20' };
              } else if (isReserved) {
                statusBadge = { text: 'رزرو شده', bg: 'bg-[#5856D6]/10 text-[#5856D6] border-[#5856D6]/20' };
              }

              return (
                <div 
                  key={tbl.id}
                  className="bg-white rounded-3xl border border-black/[0.06] p-4.5 flex flex-col justify-between shadow-[0_2px_8px_rgba(0,0,0,0.03),0_1px_2px_rgba(0,0,0,0.02)] hover:shadow-[0_8px_20px_rgba(0,0,0,0.05)] transition-all relative"
                >
                  {/* Top: Section and Status */}
                  <div className="flex items-center justify-between mb-3">
                    <span className="text-[11px] font-medium text-neutral-500 px-2 py-0.5 rounded-lg bg-black/[0.04]">
                      {tbl.section}
                    </span>
                    <span className={`text-[11px] px-2.5 py-0.5 rounded-full border ${statusBadge.bg} font-medium`}>
                      {statusBadge.text}
                    </span>
                  </div>

                  {/* Middle: Title & Capacity */}
                  <div className="my-2 text-center">
                    <h3 className="text-xl font-bold text-neutral-900 tracking-tight">{tbl.title}</h3>
                    <p className="text-xs text-neutral-400 mt-0.5 font-medium">ظرفیت: {tbl.capacity} نفر</p>
                  </div>

                  {/* QR Code Action Button */}
                  <div className="my-3 pt-3 border-t border-black/[0.04]">
                    <button
                      onClick={() => setQrModalTable(tbl)}
                      className="w-full py-2.5 rounded-2xl bg-[#007AFF]/5 hover:bg-[#007AFF]/10 border border-[#007AFF]/15 text-[#007AFF] text-xs font-semibold transition-all flex items-center justify-center gap-2 cursor-pointer group active:scale-[0.98]"
                    >
                      <QrCode size={15} className="group-hover:scale-110 transition-transform" />
                      <span>مشاهده و چاپ بارکد QR</span>
                    </button>
                  </div>

                  {/* Footer Actions: Edit / Delete */}
                  <div className="flex items-center justify-between pt-2 border-t border-black/[0.04] text-xs text-neutral-500">
                    <div className="flex items-center gap-1">
                      {can('tables_manage') && (
                        <>
                          <button
                            onClick={() => handleOpenEditTable(tbl)}
                            className="p-1.5 rounded-xl hover:bg-black/[0.04] text-neutral-600 active:scale-90 transition-all cursor-pointer"
                            title="ویرایش میز"
                          >
                            <Edit2 size={14} />
                          </button>
                          <button
                            onClick={() => handleDeleteTable(tbl.id)}
                            className="p-1.5 rounded-lg hover:bg-rose-50 text-rose-500 cursor-pointer"
                            title="حذف میز"
                          >
                            <Trash2 size={15} />
                          </button>
                        </>
                      )}
                    </div>

                    <a
                      href={`${baseMenuUrl}?mode=menu&table=${tbl.number}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-1 text-[11px] text-slate-400 hover:text-blue-600 font-medium"
                      title="مشاهده مستقیم منو"
                    >
                      <span>تست منو</span>
                      <ExternalLink size={12} />
                    </a>
                  </div>
                </div>
              );
            })}
          </div>

        </div>
      )}

      {/* SUB-TAB 2: NETWORK ORDERS (TABLET & QR ORDERS) */}
      {activeSubTab === 'orders' && (
        <div className="flex-1 flex flex-col p-4 md:p-6 overflow-hidden">
          <div className="flex items-center justify-between mb-4 shrink-0">
            <div>
              <h2 className="text-base font-black text-slate-800">سفارشات زنده دریافتی از تبلت‌ها و بارکدها</h2>
              <p className="text-xs text-slate-500">سفارش‌های ثبت شده سر میزها به صورت زنده در این بخش نمایش داده می‌شوند.</p>
            </div>
            
            <button
              onClick={() => db.networkOrders.clear()}
              className="px-3 py-1.5 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-700 text-xs font-bold transition-all cursor-pointer"
            >
              پاک‌سازی تاریخچه سفارشات شبکه
            </button>
          </div>

          <div className="flex-1 overflow-y-auto space-y-3 pr-1">
            {!pendingOrders || pendingOrders.length === 0 ? (
              <div className="text-center py-16 bg-white rounded-3xl border border-slate-200 p-8">
                <Tablet size={40} className="mx-auto text-slate-300 mb-3" />
                <h3 className="font-bold text-slate-700 text-sm">هیچ سفارش آنلاینی در صف وجود ندارد</h3>
                <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
                  هنگامی که مشتریان بارکد روی میز را اسکن کرده و سفارش دهند یا گارسون با تبلت سفارش ثبت کند، فوراً همراه با آلارم صوتی در این قسمت نمایش می‌یابد.
                </p>
              </div>
            ) : (
              pendingOrders.map(order => {
                const finalOrder = findFinalizedOrderForNetwork(order, allFinalOrders);
                const invoiced = isNetworkOrderInvoiced(order, finalOrder);
                const finalInvNum = invoiced ? getFinalInvoiceNumber(order, finalOrder) : undefined;
                const customerInfo = resolveCustomerDetailsForOrder(order, finalOrder, allCustomers);

                const isPending = !invoiced && order.status === 'pending';
                const isAccepted = !invoiced && order.status === 'accepted';
                const isRejected = !invoiced && order.status === 'rejected';

                let statusBadge = 'bg-amber-100 text-amber-800 border-amber-300';
                let statusLabel = 'در انتظار بررسی و تایید در صندوق';
                if (invoiced) {
                  statusBadge = 'bg-emerald-100 text-emerald-800 border-emerald-300';
                  statusLabel = finalInvNum
                    ? `فاکتور نهایی #${finalInvNum} • قفل شده (عدم فاکتور مجدد) ✓`
                    : 'ثبت و تسویه شده در صندوق • قفل شده ✓';
                } else if (isAccepted) {
                  statusBadge = 'bg-blue-100 text-blue-800 border-blue-300';
                  statusLabel = 'تایید شده و باز در صندوق ✓';
                } else if (isRejected) {
                  statusBadge = 'bg-rose-100 text-rose-800 border-rose-300';
                  statusLabel = 'رد شده';
                }

                return (
                  <div 
                    key={order.id || order.tempId}
                    className={`bg-white rounded-2xl border p-4.5 shadow-xs transition-all ${
                      isPending
                        ? 'border-amber-300 ring-2 ring-amber-200/50'
                        : invoiced
                        ? 'border-emerald-200 bg-emerald-50/15'
                        : 'border-slate-200'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-3 py-1 rounded-xl bg-blue-600 text-white font-black text-xs shadow-xs">
                          {order.tableTitle || `میز ${order.tableNumber}`}
                        </span>
                        <span className={`inline-flex items-center gap-1 text-[11px] px-2.5 py-0.5 rounded-full border font-bold ${statusBadge}`}>
                          {invoiced && <Lock size={11} className="text-emerald-700" />}
                          <span>{statusLabel}</span>
                        </span>
                        <span className="text-[11px] text-slate-500">
                          مبدا: {order.source === 'waiter_tablet' ? `گارسون (${order.waiterName || 'پرسنل'})` : order.source === 'customer_wallet' ? 'باشگاه مشتریان' : 'بارکد مشتری سر میز'}
                        </span>
                      </div>

                      <div className="text-left text-xs font-mono text-slate-500">
                        {order.createdAt ? new Date(order.createdAt).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : ''}
                      </div>
                    </div>

                    {/* Customer & Customer Club Info Strip */}
                    {(customerInfo.name || customerInfo.phone || customerInfo.isClubMember) && (
                      <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-indigo-50 text-indigo-800 border border-indigo-200/80 font-bold">
                          <User size={12} />
                          <span>{customerInfo.name || 'مشتری'}</span>
                          {customerInfo.phone && (
                            <span dir="ltr" className="font-mono text-[10px] text-indigo-600 mr-1">
                              {customerInfo.phone}
                            </span>
                          )}
                        </span>
                        {customerInfo.isClubMember ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-amber-50 text-amber-800 border border-amber-200 font-bold">
                            <Crown size={12} className="text-amber-600" />
                            <span>
                              عضو باشگاه ({CUSTOMER_TIER_LABELS[customerInfo.tier || 'bronze'] || 'برنزی'})
                            </span>
                            {customerInfo.subscriptionCode && (
                              <span dir="ltr" className="font-mono text-[10px] text-amber-700">
                                #{customerInfo.subscriptionCode}
                              </span>
                            )}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-xl bg-slate-100 text-slate-600 font-semibold">
                            <span>مشتری عادی</span>
                          </span>
                        )}
                      </div>
                    )}

                    {/* Items table */}
                    <div className="my-3 space-y-1.5">
                      <div className="grid grid-cols-12 text-[11px] font-bold text-slate-500 pb-1 border-b border-slate-100">
                        <span className="col-span-6">نام غذا / نوشیدنی</span>
                        <span className="col-span-2 text-center">تعداد</span>
                        <span className="col-span-4 text-left">مبلغ کل</span>
                      </div>
                      {order.items.map((item, idx) => (
                        <div key={idx} className="grid grid-cols-12 text-xs text-slate-700 py-1 border-b border-dashed border-slate-100">
                          <div className="col-span-6">
                            <span className="font-bold">{item.name}</span>
                            {item.note && (
                              <span className="block text-[10px] text-amber-700 mt-0.5 bg-amber-50 px-1.5 py-0.2 rounded w-fit">
                                یادداشت: {item.note}
                              </span>
                            )}
                          </div>
                          <span className="col-span-2 text-center font-bold text-slate-900">{item.quantity}</span>
                          <span className="col-span-4 text-left font-mono font-bold text-blue-600">
                            {formatPosCurrency(item.price * item.quantity)}
                          </span>
                        </div>
                      ))}
                    </div>

                    {/* Notes & Actions */}
                    <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                      <div>
                        {order.notes && (
                          <p className="text-xs text-slate-600 bg-slate-50 p-2 rounded-xl border border-slate-100">
                            <strong>توضیحات کلی:</strong> {order.notes}
                          </p>
                        )}
                        <span className="text-xs font-black text-slate-800 block mt-1">
                          جمع سفارش: <strong className="text-blue-600">{formatPosCurrency(finalOrder?.total ?? order.subtotal)}</strong>
                        </span>
                      </div>

                      {/* Action buttons (strictly locked when invoiced) */}
                      <div className="flex flex-wrap items-center gap-2">
                        {invoiced ? (
                          <button
                            type="button"
                            onClick={() => setInspectingNetworkOrder({ networkOrder: order, finalOrder })}
                            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs transition-all cursor-pointer active:scale-95"
                          >
                            <Eye size={14} />
                            <span>
                              {finalInvNum
                                ? `جزئیات فاکتور #${finalInvNum} و مشتری`
                                : 'مشاهده جزئیات فاکتور و مشتری'}
                            </span>
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => setInspectingNetworkOrder({ networkOrder: order, finalOrder })}
                              className="flex items-center gap-1 px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-all cursor-pointer"
                            >
                              <Eye size={14} />
                              <span>جزئیات و مشتری</span>
                            </button>
                            {isPending && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleRejectOrder(order)}
                                  className="px-3 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold transition-all cursor-pointer"
                                >
                                  رد سفارش
                                </button>

                                <button
                                  type="button"
                                  onClick={() => handleAcceptOrder(order)}
                                  className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-md shadow-blue-500/20 transition-all cursor-pointer active:scale-95"
                                >
                                  <CheckCircle2 size={16} />
                                  <span>باز کردن و تایید در صندوق</span>
                                </button>
                              </>
                            )}
                            {isAccepted && onLoadOrderToPos && (
                              <button
                                type="button"
                                onClick={() => handleAcceptOrder(order)}
                                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-bold transition-all cursor-pointer"
                              >
                                <ExternalLink size={14} />
                                <span>نمایش تب در صندوق</span>
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* SUB-TAB 3: NETWORK & TABLET CONNECTION SETTINGS */}
      {activeSubTab === 'network' && (
        <div className="flex-1 flex flex-col p-4 md:p-6 overflow-y-auto max-w-4xl mx-auto w-full">
          <div className="space-y-6">
            
            {/* Guide Card */}
            <div className="bg-white rounded-3xl border border-slate-200 p-6 shadow-xs">
              <h3 className="text-base font-black text-slate-800 mb-2">راهنمای اتصال تبلت و موبایل در شبکه محلی (Wi-Fi)</h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                کامپیوتر صندوق شما به عنوان سرور اصلی عمل می‌کند. تبلت‌های گارسون‌ها و گوشی‌های مشتریان تنها با اتصال به همان مودم وای‌فای رستوران می‌توانند منو را باز کرده و سفارش ثبت نمایند.
              </p>

              {/* Server IP info box */}
              <div className="mt-4 p-4 rounded-2xl bg-blue-50/70 border border-blue-200 flex flex-col sm:flex-row items-center justify-between gap-4">
                <div>
                  <span className="text-xs font-bold text-blue-900 block">آدرس کامپیوتر در شبکه محلی:</span>
                  <span dir="ltr" className="text-base font-black text-blue-700 font-mono select-all">
                    {baseMenuUrl}
                  </span>
                  <p className="text-[11px] text-blue-600 mt-0.5">
                    (تبلت‌ها یا مرورگر گوشی‌ها کافیست این آدرس را باز نمایند)
                  </p>
                </div>

                <button
                  onClick={refreshNetworkInfo}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white border border-blue-200 text-blue-700 text-xs font-bold hover:bg-blue-100 transition-all cursor-pointer"
                >
                  <RefreshCw size={14} />
                  <span>بروزرسانی وضعیت شبکه</span>
                </button>
              </div>
            </div>

            {/* Quick QR codes for Staff / Customer */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              
              {/* QR 1: Waiter Tablet Mode */}
              <div className="bg-white rounded-3xl border border-slate-200 p-5 flex flex-col items-center text-center shadow-xs">
                <div className="w-10 h-10 rounded-2xl bg-blue-600 text-white flex items-center justify-center mb-3">
                  <Tablet size={22} />
                </div>
                <h4 className="font-black text-sm text-slate-800 mb-1">اسکن با تبلت گارسون</h4>
                <p className="text-xs text-slate-500 mb-3">برای ورود مستقیم تبلت یا موبایل پرسنل به حالت سفارش‌گیر سر میز</p>

                <div className="p-2 bg-white rounded-2xl border border-slate-200 shadow-inner mb-3">
                  <QrCodeDisplay url={`${baseMenuUrl}?mode=waiter`} size={170} />
                </div>

                <a
                  href={`${baseMenuUrl}?mode=waiter`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs font-bold text-blue-600 hover:underline flex items-center gap-1"
                >
                  <span>باز کردن صفحه سفارش‌گیر تبلت</span>
                  <ExternalLink size={13} />
                </a>
              </div>

              {/* QR 2: Customer Sample Menu */}
              <div className="bg-white rounded-3xl border border-slate-200 p-5 flex flex-col items-center text-center shadow-xs">
                <div className="w-10 h-10 rounded-2xl bg-amber-500 text-white flex items-center justify-center mb-3">
                  <QrCode size={22} />
                </div>
                <h4 className="font-black text-sm text-slate-800 mb-1">تست منوی دیجیتال مشتری</h4>
                <p className="text-xs text-slate-500 mb-3">نمونه‌ای از صفحه منویی که مشتری با اسکن بارکد میز ۱ مشاهده می‌کند</p>

                <div className="p-2 bg-white rounded-2xl border border-slate-200 shadow-inner mb-3">
                  <QrCodeDisplay url={`${baseMenuUrl}?mode=menu&table=1`} size={170} />
                </div>

                <a
                  href={`${baseMenuUrl}?mode=menu&table=1`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs font-bold text-blue-600 hover:underline flex items-center gap-1"
                >
                  <span>مشاهده نمونه منوی دیجیتال</span>
                  <ExternalLink size={13} />
                </a>
              </div>

            </div>

            {/* Wi-Fi Settings Card */}
            <div className="bg-white rounded-3xl border border-slate-200 p-6 shadow-xs">
              <div className="flex items-center gap-2 mb-3">
                <Wifi size={20} className="text-blue-600" />
                <h3 className="text-sm font-black text-slate-800">تنظیمات وای‌فای رستوران (نمایش روی بارکد میزها)</h3>
              </div>
              <p className="text-xs text-slate-500 mb-4">
                نام و رمز وای‌فای وارد شده در این بخش، به‌صورت خودکار بر روی کارت‌های بارکد میزها چاپ می‌شود تا مشتریان بتوانند به اینترنت رستوران وصل شوند.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">نام شبکه وای‌فای (SSID):</label>
                  <input
                    type="text"
                    dir="ltr"
                    placeholder="مثلاً: Arka_Guest"
                    value={wifiSsid}
                    onChange={e => setWifiSsid(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">رمز عبور وای‌فای:</label>
                  <input
                    type="text"
                    dir="ltr"
                    placeholder="مثلاً: 12345678"
                    value={wifiPassword}
                    onChange={e => setWifiPassword(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-mono"
                  />
                </div>
              </div>

              {/* Custom server URL override */}
              <div className="mt-4 pt-3 border-t border-slate-100">
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  آدرس اختصاصی سرور / دامنه (اختیاری):
                </label>
                <input
                  type="text"
                  dir="ltr"
                  placeholder="http://192.168.1.100:3000 یا https://menu.myrestaurant.ir"
                  value={customServerUrl}
                  onChange={e => setCustomServerUrl(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-mono"
                />
                <span className="text-[11px] text-slate-400 mt-1 block">
                  در صورت خالی بودن، آدرس به‌صورت خودکار از شبکه تشخیص داده می‌شود.
                </span>
              </div>

              <div className="mt-4 flex items-center justify-between">
                {wifiSaved && (
                  <span className="text-xs font-bold text-emerald-600 flex items-center gap-1">
                    <CheckCircle2 size={16} />
                    <span>تنظیمات با موفقیت ذخیره شد.</span>
                  </span>
                )}
                <button
                  onClick={handleSaveWifi}
                  className="mr-auto px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-xs transition-all cursor-pointer"
                >
                  ذخیره اطلاعات وای‌فای و سرور
                </button>
              </div>
            </div>

          </div>
        </div>
      )}

      {/* MODAL: ADD / EDIT TABLE */}
      {isTableModalOpen && (
        <div 
          className="fixed inset-0 z-[100] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
          onClick={() => setIsTableModalOpen(false)}
        >
          <div 
            className="w-full max-w-md max-h-[88dvh] flex flex-col overflow-hidden bg-white rounded-3xl shadow-2xl"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 sm:px-6 py-4 border-b border-slate-100 shrink-0 bg-white">
              <h3 className="font-black text-base text-slate-800">
                {editingTable ? 'ویرایش مشخصات میز' : 'افزودن میز جدید'}
              </h3>
              <button onClick={() => setIsTableModalOpen(false)} className="text-slate-400 hover:text-slate-600 cursor-pointer">
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleSaveTable} className="flex flex-col flex-1 min-h-0 overflow-hidden">
              <div className="flex-1 overflow-y-auto px-5 sm:px-6 py-4 space-y-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">شماره عددی میز:</label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={tableForm.number}
                    onChange={e => setTableForm({ ...tableForm, number: parseInt(e.target.value) || 1 })}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">عنوان / نام نمایشی میز:</label>
                  <input
                    type="text"
                    required
                    placeholder="مثلاً: میز ۱، آلاچیق ۲، VIP"
                    value={tableForm.title}
                    onChange={e => setTableForm({ ...tableForm, title: e.target.value })}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">بخش / سالن:</label>
                  <input
                    type="text"
                    required
                    placeholder="مثلاً: سالن اصلی، تراس، حیاط، روف گاردن"
                    value={tableForm.section}
                    onChange={e => setTableForm({ ...tableForm, section: e.target.value })}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">ظرفیت صندلی (نفر):</label>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={tableForm.capacity}
                    onChange={e => setTableForm({ ...tableForm, capacity: parseInt(e.target.value) || 4 })}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">وضعیت فعلی:</label>
                  <select
                    value={tableForm.status}
                    onChange={e => setTableForm({ ...tableForm, status: e.target.value as any })}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold"
                  >
                    <option value="empty">خالی و آماده پذیرش</option>
                    <option value="occupied">مشغول</option>
                    <option value="reserved">رزرو شده</option>
                    <option value="needs_waiter">درخواست گارسون</option>
                  </select>
                </div>
              </div>

              <div className="shrink-0 px-5 sm:px-6 py-3.5 border-t border-slate-100 bg-white flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsTableModalOpen(false)}
                  className="px-4 py-2 rounded-xl bg-slate-100 text-slate-700 text-xs font-bold cursor-pointer"
                >
                  انصراف
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-xl bg-blue-600 text-white text-xs font-bold shadow-xs hover:bg-blue-700 cursor-pointer"
                >
                  ذخیره میز
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: SINGLE TABLE QR CARD PREVIEW & PRINT */}
      {qrModalTable && (
        <div 
          className="fixed inset-0 z-[100] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
          onClick={() => setQrModalTable(null)}
        >
          <div 
            className="w-full max-w-sm max-h-[88dvh] overflow-y-auto bg-white rounded-3xl p-5 sm:p-6 shadow-2xl flex flex-col items-center text-center"
            onClick={e => e.stopPropagation()}
          >
            <div className="w-full flex items-center justify-between pb-3 border-b border-slate-100 mb-4">
              <span className="font-black text-sm text-slate-800">کارت بارکد {qrModalTable.title}</span>
              <button onClick={() => setQrModalTable(null)} className="text-slate-400 hover:text-slate-600 cursor-pointer">
                <X size={18} />
              </button>
            </div>

            {/* Printable Card Design Preview */}
            <div 
              id="printable-single-qr"
              className="w-full bg-gradient-to-b from-slate-50 to-white rounded-3xl border-2 border-slate-800 p-5 flex flex-col items-center shadow-md relative overflow-hidden"
            >
              {/* Header */}
              <div className="mb-2">
                <h4 className="font-black text-base text-slate-900 tracking-tight">
                  {settings?.restaurantName || 'رستوران و کافی‌شاپ'}
                </h4>
                <div className="inline-block mt-1 px-4 py-1 rounded-full bg-blue-600 text-white font-black text-sm shadow-xs">
                  {qrModalTable.title}
                </div>
              </div>

              {/* QR Image */}
              <div className="p-2 bg-white rounded-2xl border-2 border-slate-200 shadow-sm my-2">
                {qrDataUrl ? (
                  <img src={qrDataUrl} alt="QR Code" className="w-48 h-48 object-contain" />
                ) : (
                  <div className="w-48 h-48 flex items-center justify-center bg-slate-50">
                    <span className="text-xs text-slate-400">در حال تولید...</span>
                  </div>
                )}
              </div>

              {/* Scan text */}
              <p className="text-[11px] font-bold text-slate-700 leading-tight px-2 mt-1">
                دوربین گوشی خود را روبه‌روی بارکد بگیرید تا منوی دیجیتال و قیمت‌ها را مشاهده نمایید.
              </p>

              {/* Wi-Fi Details if available */}
              {(settings?.wifiSsid || settings?.phone) && (
                <div className="w-full mt-3 pt-2.5 border-t border-dashed border-slate-300 text-[10px] text-slate-600 flex flex-col items-center gap-1">
                  {settings?.wifiSsid && (
                    <div className="flex items-center gap-1 font-mono">
                      <Wifi size={12} className="text-blue-600" />
                      <span>Wi-Fi: <strong>{settings.wifiSsid}</strong></span>
                      {settings.wifiPassword && (
                        <span>| رمز: <strong>{settings.wifiPassword}</strong></span>
                      )}
                    </div>
                  )}
                  {settings?.phone && (
                    <span dir="ltr" className="font-mono text-slate-500">تلفن: {settings.phone}</span>
                  )}
                </div>
              )}
            </div>

            {/* Modal Actions */}
            <div className="w-full grid grid-cols-3 gap-2 mt-5 shrink-0">
              <button
                onClick={() => handleCopyLink(qrModalTable.number)}
                className="py-2.5 px-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-all flex items-center justify-center gap-1 cursor-pointer"
                title="کپی لینک مستقیم منو"
              >
                {copiedLink ? <Check size={14} className="text-emerald-600" /> : <Copy size={14} />}
                <span>{copiedLink ? 'کپی شد' : 'کپی لینک'}</span>
              </button>

              <button
                onClick={() => handleDownloadQr(qrModalTable.number)}
                className="py-2.5 px-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-all flex items-center justify-center gap-1 cursor-pointer"
                title="دانلود عکس بارکد"
              >
                <Download size={14} />
                <span>دانلود عکس</span>
              </button>

              <button
                onClick={() => {
                  if (!qrModalTable || !qrDataUrl) return;
                  const html = `<!DOCTYPE html>
<html dir="rtl" lang="fa">
<head>
  <meta charset="utf-8" />
  <title>کارت بارکد ${escapeHtml(qrModalTable.title)} - ${escapeHtml(settings?.restaurantName || 'رستوران و کافی‌شاپ')}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: 'Vazirmatn', Tahoma, sans-serif;
      background: #ffffff;
      color: #0f172a;
      display: flex;
      justify-content: center;
      align-items: center;
      min-height: 100vh;
      padding: 16px;
      direction: rtl;
    }
    .stand-card {
      width: 340px;
      border: 2.5px dashed #94a3b8;
      border-radius: 28px;
      padding: 24px 20px;
      text-align: center;
      background: #ffffff;
    }
    .brand { font-size: 18px; font-weight: 900; color: #0f172a; margin-bottom: 8px; }
    .table-badge {
      display: inline-block;
      background: #1d4ed8;
      color: #ffffff;
      font-size: 15px;
      font-weight: 900;
      padding: 5px 20px;
      border-radius: 999px;
      margin-bottom: 16px;
    }
    .qr-box {
      display: inline-block;
      padding: 12px;
      border: 2px solid #cbd5e1;
      border-radius: 20px;
      margin-bottom: 14px;
    }
    .qr-box img { width: 210px; height: 210px; display: block; object-fit: contain; }
    .hint { font-size: 12px; font-weight: 700; color: #334155; line-height: 1.7; }
    .wifi-box {
      margin-top: 14px;
      padding-top: 12px;
      border-top: 1px dashed #cbd5e1;
      font-size: 11px;
      color: #475569;
      line-height: 1.8;
    }
    @media print {
      body { padding: 0; min-height: auto; }
      @page { size: A5 portrait; margin: 10mm; }
    }
  </style>
</head>
<body>
  <div class="stand-card">
    <div class="brand">${escapeHtml(settings?.restaurantName || 'رستوران و کافی‌شاپ')}</div>
    <div class="table-badge">${escapeHtml(qrModalTable.title)}</div>
    <div class="qr-box"><img src="${qrDataUrl}" alt="QR Code" /></div>
    <p class="hint">دوربین گوشی خود را روبه‌روی بارکد بگیرید تا منوی دیجیتال و قیمت‌ها را مشاهده نمایید.</p>
    ${
      settings?.wifiSsid || settings?.phone
        ? `<div class="wifi-box">
            ${settings?.wifiSsid ? `<div>Wi-Fi: <strong>${escapeHtml(settings.wifiSsid)}</strong>${settings.wifiPassword ? ` | رمز: <strong>${escapeHtml(settings.wifiPassword)}</strong>` : ''}</div>` : ''}
            ${settings?.phone ? `<div dir="ltr">تلفن: ${escapeHtml(settings.phone)}</div>` : ''}
          </div>`
        : ''
    }
  </div>
</body>
</html>`;
                  printCustomHtml(html);
                }}
                className="py-2.5 px-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-all flex items-center justify-center gap-1 shadow-xs cursor-pointer"
                title="چاپ کارت میز"
              >
                <Printer size={14} />
                <span>چاپ کارت</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: BATCH PRINT ALL TABLE CARDS (A4 GRID) */}
      {isBatchPrintOpen && (
        <div 
          className="fixed inset-0 z-[100] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
          onClick={() => setIsBatchPrintOpen(false)}
        >
          <div 
            className="w-full max-w-4xl bg-white rounded-3xl p-6 shadow-2xl my-auto"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-4 border-b border-slate-100 mb-4">
              <div>
                <h3 className="font-black text-base text-slate-800">چاپ گروهی بارکد تمامی میزها (قالب استند و برچسب)</h3>
                <p className="text-xs text-slate-500">آماده چاپ روی برگه A4 جهت برش و قرار دادن داخل استندهای روی میز</p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    if (!tables || tables.length === 0) return;
                    const cardsHtml = tables
                      .map((tbl) => {
                        const imgSrc = batchQrCodes[tbl.number];
                        return `<div class="card">
                          <div class="brand">${escapeHtml(settings?.restaurantName || 'رستوران')}</div>
                          <div class="badge">${escapeHtml(tbl.title)}</div>
                          <div class="qr-wrap">${imgSrc ? `<img src="${imgSrc}" alt="${escapeHtml(tbl.title)}" />` : '<span>بدون بارکد</span>'}</div>
                          <div class="hint">اسکن با دوربین گوشی جهت مشاهده منو</div>
                          ${settings?.wifiSsid ? `<div class="wifi">Wi-Fi: ${escapeHtml(settings.wifiSsid)}</div>` : ''}
                        </div>`;
                      })
                      .join('');
                    const html = `<!DOCTYPE html>
<html dir="rtl" lang="fa">
<head>
  <meta charset="utf-8" />
  <title>چاپ گروهی بارکد میزها - ${escapeHtml(settings?.restaurantName || 'رستوران')}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: 'Vazirmatn', Tahoma, sans-serif;
      background: #ffffff;
      color: #0f172a;
      padding: 12px;
      direction: rtl;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 12px;
    }
    .card {
      border: 2px dashed #94a3b8;
      border-radius: 18px;
      padding: 12px 10px;
      text-align: center;
      background: #ffffff;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .brand { font-size: 11px; font-weight: 800; color: #1e293b; margin-bottom: 4px; }
    .badge {
      display: inline-block;
      background: #0f172a;
      color: #ffffff;
      font-size: 11px;
      font-weight: 800;
      padding: 2px 12px;
      border-radius: 999px;
      margin-bottom: 8px;
    }
    .qr-wrap {
      display: inline-block;
      padding: 6px;
      border: 1px solid #cbd5e1;
      border-radius: 12px;
      margin-bottom: 6px;
    }
    .qr-wrap img { width: 126px; height: 126px; display: block; object-fit: contain; }
    .hint { font-size: 9.5px; font-weight: 700; color: #334155; }
    .wifi { font-size: 9px; color: #64748b; margin-top: 4px; font-family: monospace; }
    @media print {
      body { padding: 0; }
      @page { size: A4 portrait; margin: 10mm; }
    }
  </style>
</head>
<body>
  <div class="grid">${cardsHtml}</div>
</body>
</html>`;
                    printCustomHtml(html);
                  }}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-bold shadow-xs hover:bg-blue-700 cursor-pointer"
                >
                  <Printer size={16} />
                  <span>پرینت برگه</span>
                </button>
                <button onClick={() => setIsBatchPrintOpen(false)} className="text-slate-400 hover:text-slate-600">
                  <X size={20} />
                </button>
              </div>
            </div>

            {/* Batch Cards Grid for Print */}
            <div className="grid grid-cols-2 md:grid-cols-3 gap-4 max-h-[70vh] overflow-y-auto p-2">
              {tables?.map(tbl => (
                <div 
                  key={tbl.id}
                  className="border-2 border-dashed border-slate-300 rounded-3xl p-4 flex flex-col items-center text-center bg-white"
                >
                  <span className="text-xs font-black text-slate-800">{settings?.restaurantName || 'رستوران'}</span>
                  <div className="px-3 py-0.5 rounded-full bg-slate-900 text-white text-xs font-black my-1">
                    {tbl.title}
                  </div>

                  <div className="p-1.5 bg-white rounded-xl border border-slate-200 my-1">
                    {batchQrCodes[tbl.number] ? (
                      <img src={batchQrCodes[tbl.number]} alt={tbl.title} className="w-32 h-32 object-contain" />
                    ) : (
                      <div className="w-32 h-32 flex items-center justify-center bg-slate-50 text-[10px] text-slate-400">
                        بارکد...
                      </div>
                    )}
                  </div>

                  <span className="text-[10px] font-bold text-slate-700 leading-tight">
                    اسکن با دوربین گوشی جهت مشاهده منو
                  </span>

                  {settings?.wifiSsid && (
                    <span className="text-[9px] font-mono text-slate-500 mt-1">
                      Wi-Fi: {settings.wifiSsid}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Mobile App QR Modal */}
      <MobileAppQrModal
        isOpen={isMobileAppQrOpen}
        onClose={() => setIsMobileAppQrOpen(false)}
      />

      {/* Read-only Network Order / Final Invoice & Customer Club Details Modal */}
      {inspectingNetworkOrder && (() => {
        const net =
          pendingOrders?.find(
            o =>
              (inspectingNetworkOrder.networkOrder.tempId && o.tempId === inspectingNetworkOrder.networkOrder.tempId) ||
              (inspectingNetworkOrder.networkOrder.id && o.id === inspectingNetworkOrder.networkOrder.id)
          ) || inspectingNetworkOrder.networkOrder;
        const fin = findFinalizedOrderForNetwork(net, allFinalOrders) || inspectingNetworkOrder.finalOrder;
        const invoiced = isNetworkOrderInvoiced(net, fin);
        const finalInvNum = getFinalInvoiceNumber(net, fin);
        const displayItems = fin?.items && fin.items.length > 0 ? fin.items : net.items;
        const displayTotal = fin?.total ?? net.subtotal ?? 0;

        return (
          <div
            className="fixed inset-0 z-[110] flex items-center justify-center p-3 sm:p-5 bg-slate-900/60 backdrop-blur-xs"
            dir="rtl"
            onClick={() => setInspectingNetworkOrder(null)}
          >
            <div
              className="bg-white rounded-3xl max-w-lg w-full max-h-[88dvh] flex flex-col shadow-2xl border border-slate-100 overflow-hidden animate-in zoom-in-95 duration-200"
              onClick={e => e.stopPropagation()}
            >
              <div className="bg-gradient-to-r from-slate-800 to-slate-900 text-white p-4 sm:p-5 flex items-center justify-between shrink-0">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-2xl bg-white/15 flex items-center justify-center shrink-0">
                    <Receipt size={20} />
                  </div>
                  <div>
                    <h3 className="text-sm sm:text-base font-black">
                      جزئیات سفارش — {net.tableTitle || `میز ${net.tableNumber || 1}`}
                    </h3>
                    <p className="text-[11px] text-slate-300 font-mono mt-0.5">
                      {finalInvNum ? `فاکتور نهایی #${finalInvNum} • ` : ''}
                      {net.tempId}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setInspectingNetworkOrder(null)}
                  className="w-8 h-8 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center text-white cursor-pointer"
                  aria-label="بستن"
                >
                  <X size={16} />
                </button>
              </div>

              <div className="p-4 sm:p-5 overflow-y-auto space-y-4 flex-1">
                <CustomerClubSummaryCard
                  customerInfo={resolveCustomerDetailsForOrder(net, fin, allCustomers)}
                  networkOrder={net}
                  finalOrder={fin}
                  alreadyInvoiced={invoiced}
                  invoiceNumber={finalInvNum}
                />

                <div className="border border-slate-200 rounded-2xl overflow-hidden">
                  <div className="bg-slate-100 px-3.5 py-2 grid grid-cols-12 text-[11px] font-bold text-slate-600">
                    <span className="col-span-6">نام کالا / غذا</span>
                    <span className="col-span-2 text-center">تعداد</span>
                    <span className="col-span-4 text-left">مبلغ</span>
                  </div>
                  <div className="divide-y divide-slate-100">
                    {(displayItems || []).map((ordItem: any, idx: number) => (
                      <div key={idx} className="px-3.5 py-2.5 grid grid-cols-12 items-center text-xs">
                        <div className="col-span-6">
                          <div className="font-bold text-slate-800">{ordItem.name}</div>
                          {(ordItem.note || ordItem.notes) && (
                            <div className="text-[10px] text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded mt-0.5 w-fit">
                              یادداشت: {ordItem.note || ordItem.notes}
                            </div>
                          )}
                        </div>
                        <div className="col-span-2 text-center font-mono font-bold text-slate-900">
                          {ordItem.quantity}
                        </div>
                        <div className="col-span-4 text-left font-mono font-bold text-blue-600">
                          {formatPosCurrency((ordItem.price || 0) * (ordItem.quantity || 1))}
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="bg-slate-50 px-3.5 py-2.5 border-t border-slate-200 flex items-center justify-between text-xs font-black">
                    <span className="text-slate-700">مبلغ کل سفارش:</span>
                    <span className="text-blue-700 font-mono text-sm">{formatPosCurrency(displayTotal)}</span>
                  </div>
                </div>

                {net.notes && (
                  <div className="bg-amber-50/70 border border-amber-200 rounded-2xl p-3 text-xs text-amber-950">
                    <strong className="block mb-0.5">توضیحات سفارش:</strong>
                    <span>{net.notes}</span>
                  </div>
                )}
              </div>

              <div className="p-4 border-t border-slate-100 bg-slate-50 flex items-center justify-between gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setInspectingNetworkOrder(null)}
                  className="px-4 py-2 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-800 text-xs font-bold cursor-pointer"
                >
                  بستن
                </button>
                {invoiced && (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-bold">
                    <Lock size={13} className="text-emerald-600" />
                    <span>
                      {finalInvNum
                        ? `فاکتور #${finalInvNum} صادر شده — امکان فاکتور مجدد مسدود است`
                        : 'فاکتور صادر شده — امکان فاکتور مجدد مسدود است'}
                    </span>
                  </span>
                )}
              </div>
            </div>
          </div>
        );
      })()}

    </div>
  );
}

// Inline QR Code helper
function QrCodeDisplay({ url, size }: { url: string; size: number }) {
  const [dataUrl, setDataUrl] = useState('');

  useEffect(() => {
    QRCode.toDataURL(url, {
      width: size,
      margin: 1,
      color: { dark: '#0f172a', light: '#ffffff' }
    }).then(setDataUrl).catch(() => {});
  }, [url, size]);

  if (!dataUrl) {
    return <div style={{ width: size, height: size }} className="flex items-center justify-center bg-slate-100 text-xs text-slate-400">...</div>;
  }

  return <img src={dataUrl} alt="QR Code" style={{ width: size, height: size }} className="object-contain" />;
}
