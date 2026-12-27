import React, { useState, useRef, useEffect, useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { 
  db, Category, MenuItem, Order, OrderItem, Customer, RestaurantTable, 
  NetworkOrder, deductProductionStockForOrder, getMenuItemIngredients,
  updateMenuItemsOrder, updateCategoriesOrder, deleteCategorySafely,
  generateNextSubscriptionCode, normalizePersianText
} from '../../lib/db';
import { formatCurrency, formatPosCurrency, getPosCurrencyUnit, toSafeMoney, toSafeQty } from '../../lib/utils';
import { 
  Search, Plus, Minus, X, CreditCard, Receipt as ReceiptIcon, 
  Edit3, Check, ArrowLeft, ArrowRight, UtensilsCrossed, 
  BellRing, Tablet, Lock, GripVertical, ArrowUpToLine, ArrowUp, 
  ArrowDown, Move, Layers, Edit2, Trash2, Phone, Wallet, UserCheck, Users,
  ChefHat, ClipboardList, Keyboard, CheckCircle2, XCircle, Clock, ShieldCheck, Percent, AlertTriangle,
  ChevronUp, ChevronDown
} from 'lucide-react';
import {
  useWorkspaceFormKeyboardNav,
  findTopmostModalOverlay,
  isTypingTarget
} from '../../lib/keyboardNav';
import { useReactToPrint } from 'react-to-print';
import { ReceiptPrintBundle, ReceiptPrintMode } from './Receipt';
import POSPaymentModal, { POSPaymentData } from './POSPaymentModal';
import POSDailySalesDrawer, { POSDailyDrawerTab } from './POSDailySalesDrawer';
import EditOrderModal from './EditOrderModal';
import { processOrderPayment } from '../../lib/accountingServices';
import { recordSaleJournalEntry } from '../../lib/accountingJournalService';
import { updateNetworkOrderStatus } from '../../lib/networkSync';
import { useAuth } from '../../context/AuthContext';
import { useFiscalYear } from '../../context/FiscalYearContext';
import { assertFiscalYearOpenForDate } from '../../lib/fiscalYearService';
import { triggerServerDbSync } from '../../lib/serverSync';
import {
  findFinalizedOrderForNetwork,
  isNetworkOrderInvoiced,
  getFinalInvoiceNumber,
  resolveCustomerDetailsForOrder,
  checkNetworkOrderInvoicedInDb,
  getCustomerDefaultDiscount,
  normalizePhoneDigits,
  filterCustomersByQuery
} from '../../lib/networkOrderGuard';
import CustomerClubSummaryCard from '../Common/CustomerClubSummaryCard';

interface OpenTab {
  id: string; // temp id for UI
  title: string;
  customerId?: number;
  customerPhone: string;
  customerName?: string;
  customerSubscriptionCode?: string;
  customerAddress?: string;
  tableNumber?: number;
  tableTitle?: string;
  waiterName?: string;
  networkOrderId?: number;
  networkOrderTempId?: string;
  notes?: string;
  items: OrderItem[];
  discountType: 'none' | 'percent' | 'amount';
  discountValue: number;
  taxEnabled: boolean;
  preferredPaymentMethod?: 'card' | 'cash' | 'cheque' | 'mixed' | 'credit' | 'wallet';
  appliedCustomerDiscountKey?: string;
}

interface POSScreenProps {
  queuedNetworkOrder?: NetworkOrder | null;
  onConsumeQueuedNetworkOrder?: () => void;
}

const DEFAULT_EMPTY_TAB: OpenTab = {
  id: '1',
  title: 'سفارش 1',
  customerPhone: '',
  customerName: '',
  customerSubscriptionCode: '',
  customerAddress: '',
  items: [],
  discountType: 'none',
  discountValue: 0,
  taxEnabled: false
};

export default function POSScreen({ queuedNetworkOrder, onConsumeQueuedNetworkOrder }: POSScreenProps = {}) {
  const { can } = useAuth();
  const { activeFiscalYear, isClosedYear } = useFiscalYear();
  const [posActionError, setPosActionError] = useState<string | null>(null);
  const categories = useLiveQuery(() => db.categories.toArray());
  const allMenuItems = useLiveQuery(() => db.menuItems.toArray());
  const allRecipes = useLiveQuery(() => db.recipes.toArray()) || [];
  const settings = useLiveQuery(() => db.settings.toCollection().first());
  const tables = useLiveQuery(() => db.restaurantTables.toArray());
  const allNetworkOrders = useLiveQuery(() => db.networkOrders.orderBy('createdAt').reverse().toArray()) || [];
  const allOrders = useLiveQuery(() => db.orders.toArray()) || [];
  const customers = useLiveQuery(() => db.customers.toArray()) || [];
  const pendingNetworkOrders = useMemo(
    () =>
      allNetworkOrders.filter(
        (net) => net.status === 'pending' && !isNetworkOrderInvoiced(net, findFinalizedOrderForNetwork(net, allOrders))
      ),
    [allNetworkOrders, allOrders]
  );
  const isFinalizingOrderRef = useRef(false);

  const [activeCategoryId, setActiveCategoryId] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  // Category Management Modal State
  const [isCategoryModalOpen, setIsCategoryModalOpen] = useState(false);
  const [categoryNameInput, setCategoryNameInput] = useState('');
  const [editingCategory, setEditingCategory] = useState<Category | null>(null);

  // Drag & Drop / Reordering State
  const [isReorderMode, setIsReorderMode] = useState(false);
  const [draggedItemId, setDraggedItemId] = useState<number | null>(null);
  const [dragOverItemId, setDragOverItemId] = useState<number | null>(null);
  
  const [openTabs, setOpenTabs] = useState<OpenTab[]>(() => {
    try {
      const saved = sessionStorage.getItem('arka_pos_open_tabs');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {}
    return [DEFAULT_EMPTY_TAB];
  });
  const [activeTabId, setActiveTabId] = useState<string>(() => {
    try {
      return sessionStorage.getItem('arka_pos_active_tab_id') || '1';
    } catch {
      return '1';
    }
  });
  const [reviewingNetworkOrder, setReviewingNetworkOrder] = useState<NetworkOrder | null>(null);

  useEffect(() => {
    try {
      sessionStorage.setItem('arka_pos_open_tabs', JSON.stringify(openTabs));
      sessionStorage.setItem('arka_pos_active_tab_id', activeTabId);
    } catch {}
  }, [openTabs, activeTabId]);

  // Customer Autocomplete & Details
  const [clubSearchQuery, setClubSearchQuery] = useState('');
  const [showCustomerDropdown, setShowCustomerDropdown] = useState(false);
  const customerPickerBoxRef = useRef<HTMLDivElement>(null);

  const matchingCustomers = useMemo(
    () => filterCustomersByQuery(customers, clubSearchQuery, 20),
    [customers, clubSearchQuery]
  );

  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      if (
        customerPickerBoxRef.current &&
        !customerPickerBoxRef.current.contains(event.target as Node)
      ) {
        setShowCustomerDropdown(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  // Mobile cart view toggle & collapsible customer panel
  const [showCartOnMobile, setShowCartOnMobile] = useState(false);
  const [showMobileCustomerDetails, setShowMobileCustomerDetails] = useState(false);

  // Inline Price Editing
  const [editingPriceId, setEditingPriceId] = useState<number | null>(null);
  const [tempPrice, setTempPrice] = useState<string>('');

  // Today's live orders for quick viewing directly inside POS
  const todayOrders = useLiveQuery(async () => {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const startMs = startOfToday.getTime();
    const allOrders = await db.orders.toArray();
    return allOrders
      .filter(o => {
        const t = new Date(o.createdAt).getTime();
        return !Number.isNaN(t) && t >= startMs;
      })
      .sort((a, b) => {
        const diff = new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
        if (diff !== 0) return diff;
        return (b.invoiceNumber || 0) - (a.invoiceNumber || 0);
      });
  }) || [];

  const todaySummary = useMemo(() => {
    const paid = todayOrders.filter(o => o.status !== 'cancelled');
    const total = paid.reduce((sum, o) => sum + (Number(o.total) || 0), 0);
    return { count: paid.length, total };
  }, [todayOrders]);

  // Daily Sales Drawer & Edit Order Modal State
  const [isDailySalesOpen, setIsDailySalesOpen] = useState(false);
  const [dailySalesInitialTab, setDailySalesInitialTab] = useState<POSDailyDrawerTab>('orders');
  const [editingOrder, setEditingOrder] = useState<Order | null>(null);
  const [showAllPosCategories, setShowAllPosCategories] = useState(false);

  // Keyboard navigation refs & state
  const posRootRef = useRef<HTMLDivElement>(null);
  const menuGridRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const customerPhoneRef = useRef<HTMLInputElement>(null);
  const [highlightedMenuIdx, setHighlightedMenuIdx] = useState<number>(0);
  const [isKeyboardNavActive, setIsKeyboardNavActive] = useState<boolean>(false);
  const [showKeyboardHelp, setShowKeyboardHelp] = useState(false);

  useWorkspaceFormKeyboardNav(true, posRootRef);

  // For Printing (Customer Receipt + Kitchen Internal Slip without prices)
  const receiptRef = useRef<HTMLDivElement>(null);
  const [orderToPrint, setOrderToPrint] = useState<Order | null>(null);
  const [printMode, setPrintMode] = useState<ReceiptPrintMode>('both');
  const [autoPrintKitchen, setAutoPrintKitchen] = useState<boolean>(() => {
    try {
      return localStorage.getItem('arka_pos_auto_kitchen_receipt') !== 'false';
    } catch {
      return true;
    }
  });

  const toggleAutoPrintKitchen = () => {
    setAutoPrintKitchen(prev => {
      const next = !prev;
      try {
        localStorage.setItem('arka_pos_auto_kitchen_receipt', String(next));
      } catch {}
      return next;
    });
  };

  const handleTriggerPrint = (order: Order, mode: ReceiptPrintMode) => {
    setPrintMode(mode);
    setOrderToPrint({ ...order });
  };

  // For Payment
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);

  const activeTab = openTabs.find(t => t.id === activeTabId) || openTabs[0];

  // Live check: has the active tab's linked network order ALREADY been invoiced?
  const activeTabInvoicedInfo = useMemo(() => {
    if (!activeTab?.networkOrderTempId && !activeTab?.networkOrderId) {
      return { alreadyInvoiced: false as const, invoiceNumber: undefined, finalOrder: undefined, networkOrder: undefined };
    }
    const matchedNet = allNetworkOrders.find(
      (n) =>
        (activeTab.networkOrderTempId && n.tempId === activeTab.networkOrderTempId) ||
        (activeTab.networkOrderId && n.id === activeTab.networkOrderId)
    );
    const finalOrder = matchedNet
      ? findFinalizedOrderForNetwork(matchedNet, allOrders)
      : allOrders.find(
          (o) => o && o.status !== 'cancelled' && activeTab.networkOrderTempId && o.networkOrderTempId === activeTab.networkOrderTempId
        );
    const alreadyInvoiced = isNetworkOrderInvoiced(matchedNet, finalOrder);
    return {
      alreadyInvoiced,
      invoiceNumber: getFinalInvoiceNumber(matchedNet, finalOrder),
      finalOrder,
      networkOrder: matchedNet
    };
  }, [activeTab?.networkOrderTempId, activeTab?.networkOrderId, allNetworkOrders, allOrders]);
  
  const activeTabSubtotal = toSafeMoney(
    activeTab?.items.reduce((acc, item) => acc + Math.round(toSafeMoney(item.price) * toSafeQty(item.quantity)), 0) || 0
  );
  
  let discountAmount = 0;
  if (activeTab.discountType === 'percent') {
    discountAmount = Math.round((activeTabSubtotal * (Number(activeTab.discountValue) || 0)) / 100);
  } else if (activeTab.discountType === 'amount') {
    discountAmount = toSafeMoney(activeTab.discountValue);
  }

  const taxableAmount = Math.max(0, activeTabSubtotal - discountAmount);
  let taxAmount = 0;
  if (activeTab.taxEnabled && settings?.taxPercentage) {
    taxAmount = Math.round((taxableAmount * (Number(settings.taxPercentage) || 0)) / 100);
  }

  const activeTabTotal = toSafeMoney(Math.max(0, activeTabSubtotal - discountAmount + taxAmount));

  // Sync settings when loaded
  useEffect(() => {
    if (settings && openTabs.length === 1 && openTabs[0].items.length === 0 && !openTabs[0].taxEnabled && settings.taxEnabled) {
      setOpenTabs([{ ...openTabs[0], taxEnabled: settings.taxEnabled }]);
    }
  }, [settings]);

  useEffect(() => {
    if (categories?.length && activeCategoryId !== null) {
      if (!categories.some(c => c.id === activeCategoryId)) {
        setActiveCategoryId(null);
      }
    }
  }, [categories, activeCategoryId]);

  useEffect(() => {
    setClubSearchQuery('');
    setShowCustomerDropdown(false);
  }, [activeTabId]);

  const activeTabMatchedCustomer = useMemo(() => {
    if (!activeTab) return undefined;
    if (activeTab.customerId) {
      const byId = customers.find(c => Number(c.id) === Number(activeTab.customerId));
      if (byId) return byId;
    }
    const rawPhone = (activeTab.customerPhone || '').trim();
    const normPhone = normalizePhoneDigits(rawPhone);
    const rawSub = (activeTab.customerSubscriptionCode || '').trim();
    const normSub = normalizePhoneDigits(rawSub).toLowerCase();
    if (!normPhone && !rawPhone && !rawSub) return undefined;

    return customers.find(
      c =>
        (normPhone && normalizePhoneDigits(c.phone) === normPhone) ||
        (rawPhone && c.phone.trim() === rawPhone) ||
        (rawSub && c.subscriptionCode && (
          c.subscriptionCode.trim().toLowerCase() === rawSub.toLowerCase() ||
          (normSub && normalizePhoneDigits(c.subscriptionCode).toLowerCase() === normSub)
        ))
    );
  }, [activeTab?.customerId, activeTab?.customerPhone, activeTab?.customerSubscriptionCode, customers]);

  // Auto-apply a matched club member's default special discount if not yet applied on this tab
  useEffect(() => {
    if (!activeTab || !activeTabMatchedCustomer?.id) return;
    const memberKey = String(activeTabMatchedCustomer.id);
    if (activeTab.appliedCustomerDiscountKey === memberKey) return;

    const defaultDisc = getCustomerDefaultDiscount(activeTabMatchedCustomer);
    if (defaultDisc && activeTab.discountType === 'none') {
      setOpenTabs(prev =>
        prev.map(t =>
          t.id === activeTab.id
            ? {
                ...t,
                discountType: defaultDisc.discountType,
                discountValue: defaultDisc.discountValue,
                appliedCustomerDiscountKey: memberKey
              }
            : t
        )
      );
    }
  }, [activeTab?.id, activeTab?.discountType, activeTab?.appliedCustomerDiscountKey, activeTabMatchedCustomer]);

  const is58mm = settings?.receiptSettings?.paperWidth === '58mm';

  const handlePrint = useReactToPrint({
    contentRef: receiptRef,
    documentTitle: 'Receipt',
    onAfterPrint: () => setOrderToPrint(null),
    pageStyle: `
      @page {
        size: ${is58mm ? '58mm auto' : '80mm auto'};
        margin: 1.5mm 2mm 1.5mm 2mm;
      }
      @media print {
        * {
          box-sizing: border-box !important;
        }
        html, body {
          width: 100% !important;
          max-width: ${is58mm ? '52mm' : '72mm'} !important;
          margin: 0 auto !important;
          padding: 0 !important;
          background: #fff !important;
          -webkit-print-color-adjust: exact !important;
          print-color-adjust: exact !important;
        }
        .receipt-print-wrapper {
          width: 100% !important;
          max-width: ${is58mm ? '50mm' : '70mm'} !important;
          margin: 0 auto !important;
          padding: 1mm 1.5mm !important;
          box-sizing: border-box !important;
          overflow: hidden !important;
        }
        .kitchen-page-break {
          break-before: page !important;
          page-break-before: always !important;
          height: 0 !important;
          margin: 0 !important;
          padding: 0 !important;
        }
      }
    `
  });

  // Automatically trigger print when orderToPrint state updates
  useEffect(() => {
    if (orderToPrint && settings) {
      handlePrint();
    }
  }, [orderToPrint, handlePrint, settings]);

  // Sorted Categories (by custom order or id)
  const sortedCategories = useMemo(() => {
    return [...(categories || [])].sort((a, b) => {
      const orderA = a.order !== undefined && a.order !== null ? a.order : (a.id || 0);
      const orderB = b.order !== undefined && b.order !== null ? b.order : (b.id || 0);
      return orderA - orderB;
    });
  }, [categories]);

  const validCategoryIds = useMemo(() => {
    return new Set((categories || []).map(c => Number(c.id)).filter(Boolean));
  }, [categories]);

  // Scale active open invoice tabs if system currency is converted between Toman and Rial
  useEffect(() => {
    const onCurrencyChanged = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      const factor = Number(detail?.scaleFactor);
      if (!factor || factor === 1) return;
      setOpenTabs(prevTabs =>
        prevTabs.map(tab => ({
          ...tab,
          discountValue: tab.discountType === 'amount' ? Math.round(tab.discountValue * factor) : tab.discountValue,
          items: tab.items.map(it => ({
            ...it,
            price: Math.round(it.price * factor)
          }))
        }))
      );
    };
    window.addEventListener('arka_currency_changed', onCurrencyChanged);
    return () => window.removeEventListener('arka_currency_changed', onCurrencyChanged);
  }, []);

  // Sorted Menu Items (by custom order or id)
  const displayedMenuItems = useMemo(() => {
    const list = allMenuItems?.filter(item => {
      if (!item.isActive) return false;
      if (validCategoryIds.size > 0 && (!item.categoryId || !validCategoryIds.has(Number(item.categoryId)))) {
        return false;
      }
      if (searchQuery) {
        return item.name.includes(searchQuery);
      }
      if (activeCategoryId === null || activeCategoryId === undefined) {
        return true;
      }
      return Number(item.categoryId) === Number(activeCategoryId);
    }) || [];

    return [...list].sort((a, b) => {
      const orderA = a.order !== undefined && a.order !== null ? a.order : (a.id || 0);
      const orderB = b.order !== undefined && b.order !== null ? b.order : (b.id || 0);
      return orderA - orderB;
    });
  }, [allMenuItems, searchQuery, activeCategoryId, validCategoryIds]);

  // Item Drag & Drop Reorder Handlers
  const handleItemDrop = async (targetItemId: number) => {
    if (!draggedItemId || draggedItemId === targetItemId) {
      setDraggedItemId(null);
      setDragOverItemId(null);
      return;
    }

    const currentList = [...displayedMenuItems];
    const fromIndex = currentList.findIndex(i => i.id === draggedItemId);
    const toIndex = currentList.findIndex(i => i.id === targetItemId);

    if (fromIndex === -1 || toIndex === -1) {
      setDraggedItemId(null);
      setDragOverItemId(null);
      return;
    }

    const [moved] = currentList.splice(fromIndex, 1);
    currentList.splice(toIndex, 0, moved);

    await updateMenuItemsOrder(currentList.map(i => i.id!));
    setDraggedItemId(null);
    setDragOverItemId(null);
  };

  const handleMoveItemToTop = async (item: MenuItem, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    const currentList = [...displayedMenuItems];
    const idx = currentList.findIndex(i => i.id === item.id);
    if (idx <= 0) return;

    const [moved] = currentList.splice(idx, 1);
    currentList.unshift(moved);

    await updateMenuItemsOrder(currentList.map(i => i.id!));
  };

  const handleMoveItemStep = async (item: MenuItem, direction: -1 | 1, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    const currentList = [...displayedMenuItems];
    const idx = currentList.findIndex(i => i.id === item.id);
    if (idx === -1) return;
    const targetIdx = idx + direction;
    if (targetIdx < 0 || targetIdx >= currentList.length) return;

    const [moved] = currentList.splice(idx, 1);
    currentList.splice(targetIdx, 0, moved);

    await updateMenuItemsOrder(currentList.map(i => i.id!));
  };

  // Category CRUD & Reorder Handlers
  const handleMoveCategoryStep = async (cat: Category, direction: -1 | 1, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    const currentList = [...sortedCategories];
    const idx = currentList.findIndex(c => c.id === cat.id);
    if (idx === -1) return;
    const targetIdx = idx + direction;
    if (targetIdx < 0 || targetIdx >= currentList.length) return;

    const [moved] = currentList.splice(idx, 1);
    currentList.splice(targetIdx, 0, moved);

    await updateCategoriesOrder(currentList.map(c => c.id!));
  };

  const handleSaveCategory = async () => {
    const trimmed = categoryNameInput.trim();
    if (!trimmed) return;

    if (editingCategory?.id) {
      await db.categories.update(editingCategory.id, { name: trimmed });
    } else {
      const nextOrder = (categories?.length || 0) + 1;
      const newId = await db.categories.add({ name: trimmed, order: nextOrder } as Category);
      setActiveCategoryId(newId);
    }
    setCategoryNameInput('');
    setEditingCategory(null);
    triggerServerDbSync(50);
  };

  const handleDeleteCategory = async (cat: Category) => {
    if (!cat.id) return;
    const count = allMenuItems?.filter(i => i.categoryId === cat.id).length || 0;
    
    if (count === 0) {
      if (window.confirm(`آیا از حذف دسته‌بندی «${cat.name}» مطمئن هستید؟`)) {
        await deleteCategorySafely(cat.id, true);
        if (activeCategoryId === cat.id) setActiveCategoryId(null);
      }
      return;
    }

    const confirmed = window.confirm(
      `دسته‌بندی «${cat.name}» دارای ${count} قلم کالا می‌باشد.\n\n` +
      `برای حذف دسته‌بندی و انتقال کالاها به گروه «سایر اقلام و متفرقه» روی OK کلیک کنید.\n` +
      `برای انصراف روی Cancel کلیک کنید.`
    );
    if (confirmed) {
      await deleteCategorySafely(cat.id, false);
      if (activeCategoryId === cat.id) setActiveCategoryId(null);
    }
  };

  const handleNewTab = () => {
    const newId = Date.now().toString();
    setOpenTabs([...openTabs, { 
      id: newId, 
      title: `سفارش ${openTabs.length + 1}`, 
      customerPhone: '', 
      customerName: '', 
      customerSubscriptionCode: '', 
      customerAddress: '', 
      items: [],
      discountType: 'none',
      discountValue: 0,
      taxEnabled: settings?.taxEnabled ?? false
    }]);
    setActiveTabId(newId);
  };

  const handleCloseTab = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (openTabs.length === 1) {
      setOpenTabs([{ 
        id: Date.now().toString(), 
        title: 'سفارش 1', 
        customerPhone: '', 
        customerName: '', 
        customerSubscriptionCode: '', 
        customerAddress: '', 
        items: [],
        discountType: 'none',
        discountValue: 0,
        taxEnabled: settings?.taxEnabled ?? false
      }]);
      return;
    }
    const newTabs = openTabs.filter(t => t.id !== id);
    setOpenTabs(newTabs);
    if (activeTabId === id) setActiveTabId(newTabs[0].id);
  };

  const updateActiveTab = (updates: Partial<OpenTab>) => {
    setOpenTabs(openTabs.map(t => t.id === activeTabId ? { ...t, ...updates } : t));
  };

  const handleAddItem = (menuItem: MenuItem) => {
    if (activeTabInvoicedInfo.alreadyInvoiced) return;
    const existingItem = activeTab.items.find(i => i.menuItemId === menuItem.id);
    if (existingItem) {
      updateActiveTab({
        items: activeTab.items.map(i => 
          i.menuItemId === menuItem.id ? { ...i, quantity: i.quantity + 1 } : i
        )
      });
    } else {
      updateActiveTab({
        items: [...activeTab.items, { 
          menuItemId: menuItem.id!, 
          name: menuItem.name, 
          price: menuItem.price, 
          quantity: 1 
        }]
      });
    }
  };

  const handleAdjustQuantity = (menuItemId: number, delta: number) => {
    if (activeTabInvoicedInfo.alreadyInvoiced) return;
    updateActiveTab({
      items: activeTab.items.map(i => {
        if (i.menuItemId === menuItemId) {
          const newQ = i.quantity + delta;
          return newQ > 0 ? { ...i, quantity: newQ } : i;
        }
        return i;
      }).filter(i => i.quantity > 0)
    });
  };

  const handleStartPriceEdit = (item: OrderItem) => {
    if (activeTabInvoicedInfo.alreadyInvoiced) return;
    setEditingPriceId(item.menuItemId);
    setTempPrice(item.price.toString());
  };

  const handleSavePrice = (menuItemId: number) => {
    if (activeTabInvoicedInfo.alreadyInvoiced) {
      setEditingPriceId(null);
      return;
    }
    const newPrice = Number(tempPrice);
    if (!isNaN(newPrice) && newPrice >= 0) {
      updateActiveTab({
        items: activeTab.items.map(i => i.menuItemId === menuItemId ? { ...i, price: newPrice } : i)
      });
    }
    setEditingPriceId(null);
  };

  const handleRemoveItem = (menuItemId: number) => {
    if (activeTabInvoicedInfo.alreadyInvoiced) return;
    updateActiveTab({
      items: activeTab.items.filter(i => i.menuItemId !== menuItemId)
    });
  };

  const handleCheckout = async () => {
    if (activeTab.items.length === 0) return;

    // Hard anti-double-invoicing guard for network / QR / waiter orders
    if (activeTab.networkOrderTempId || activeTab.networkOrderId) {
      const check = await checkNetworkOrderInvoicedInDb(activeTab.networkOrderTempId, activeTab.networkOrderId);
      if (check.alreadyInvoiced) {
        if (check.networkOrder) {
          setReviewingNetworkOrder(check.networkOrder);
        }
        return;
      }
    }

    try {
      setPosActionError(null);
      await assertFiscalYearOpenForDate(new Date(), 'ثبت فاکتور فروش جدید در صندوق');
      setIsPaymentModalOpen(true);
    } catch (err: any) {
      setPosActionError(err?.message || 'سال مالی جاری بسته است و امکان ثبت فاکتور جدید وجود ندارد.');
    }
  };

  const handleConfirmPayment = async (paymentData: POSPaymentData) => {
    if (isFinalizingOrderRef.current) return;
    isFinalizingOrderRef.current = true;
    setIsPaymentModalOpen(false);
    setPosActionError(null);

    try {
      const orderCreatedAt = new Date();
      await assertFiscalYearOpenForDate(orderCreatedAt, 'ثبت فاکتور فروش جدید در صندوق');

      // Final authoritative anti-double-invoicing check right before persisting Order
      if (activeTab.networkOrderTempId || activeTab.networkOrderId) {
        const check = await checkNetworkOrderInvoicedInDb(activeTab.networkOrderTempId, activeTab.networkOrderId);
        if (check.alreadyInvoiced) {
          if (check.networkOrder) {
            setReviewingNetworkOrder(check.networkOrder);
          }
          return;
        }
      }

      const phone = (paymentData.customerPhone ?? activeTab.customerPhone).trim();
      const name = (paymentData.customerName ?? activeTab.customerName ?? '').trim();
      const address = (paymentData.customerAddress ?? activeTab.customerAddress ?? '').trim();
      let subscriptionCode = (paymentData.customerSubscriptionCode ?? activeTab.customerSubscriptionCode ?? '').trim();
      let customerId = paymentData.customerId ?? activeTab.customerId;

      // Auto upsert customer details to Customer Club database when matched by ID or valid phone
      let existingCustomer = customerId ? await db.customers.get(customerId) : undefined;
      if (!existingCustomer && phone) {
        const normPhone = normalizePhoneDigits(phone);
        existingCustomer =
          (await db.customers.where('phone').equals(phone).first()) ||
          (normPhone ? customers.find(c => normalizePhoneDigits(c.phone) === normPhone) : undefined);
      }

      if (existingCustomer?.id) {
        customerId = existingCustomer.id;
        if (!subscriptionCode) {
          subscriptionCode = existingCustomer.subscriptionCode || await generateNextSubscriptionCode();
        }
        await db.customers.update(existingCustomer.id, {
          name: name || existingCustomer.name || '',
          phone: phone || existingCustomer.phone || '',
          subscriptionCode,
          birthDate: paymentData.customerBirthDate || existingCustomer.birthDate,
          address: address || existingCustomer.address || ''
        });
      } else if (phone) {
        if (!subscriptionCode) {
          subscriptionCode = await generateNextSubscriptionCode();
        }
        customerId = await db.customers.add({
          phone,
          name,
          subscriptionCode,
          birthDate: paymentData.customerBirthDate || undefined,
          address,
          walletBalance: 0,
          tier: 'bronze',
          isClubApproved: false,
          defaultDiscountType: 'none',
          defaultDiscountValue: 0,
          createdAt: new Date()
        }) as number;
      }

      // Get Max Invoice Number
      const lastOrder = await db.orders.orderBy('invoiceNumber').last();
      const nextInvoiceNum = (lastOrder?.invoiceNumber || 1000) + 1;

      const newOrder: Order = {
        invoiceNumber: nextInvoiceNum,
        createdAt: orderCreatedAt,
        customerId,
        customerPhone: phone,
        customerName: name,
        customerSubscriptionCode: subscriptionCode,
        customerAddress: address,
        tableNumber: activeTab.tableNumber,
        tableTitle: activeTab.tableTitle,
        waiterName: activeTab.waiterName,
        orderType: activeTab.tableNumber ? 'dine_in' : (address ? 'delivery' : 'takeaway'),
        items: [...activeTab.items],
        subtotal: activeTabSubtotal,
        discountType: activeTab.discountType,
        discountValue: activeTab.discountValue,
        taxEnabled: activeTab.taxEnabled,
        taxPercentage: settings?.taxPercentage || 0,
        taxAmount: taxAmount,
        total: activeTabTotal,
        paymentMethod: paymentData.method,
        walletAmount: paymentData.walletAmount,
        bankAccountId: paymentData.bankAccountId,
        bankAccountName: paymentData.bankAccountName,
        cashBoxId: paymentData.cashBoxId,
        cashBoxName: paymentData.cashBoxName,
        cardAmount: paymentData.cardAmount,
        cashAmount: paymentData.cashAmount,
        posTrackingCode: paymentData.posTrackingCode,
        chequeNumber: paymentData.chequeNumber,
        chequeDueDate: paymentData.chequeDueDate,
        chequeSayad: paymentData.chequeSayad,
        chequeBankName: paymentData.chequeBankName,
        chequeDrawer: paymentData.chequeDrawer,
        networkOrderTempId: activeTab.networkOrderTempId,
        currencyUnit: getPosCurrencyUnit(),
        status: 'paid'
      };

      const orderId = await db.orders.add(newOrder);
      const savedOrder = { ...newOrder, id: orderId };

      if (activeTab.networkOrderTempId || activeTab.networkOrderId) {
        await updateNetworkOrderStatus(
          activeTab.networkOrderId || 0,
          activeTab.networkOrderTempId || '',
          'completed',
          {
            completedOrderId: orderId,
            completedInvoiceNumber: nextInvoiceNum,
            customerName: name || undefined,
            customerPhone: phone || undefined,
            customerSubscriptionCode: subscriptionCode || undefined
          }
        ).catch(() => {});
      }

      // Deduct raw materials from kitchen/production warehouse & calculate exact COGS
      try {
        const cogsResult = await deductProductionStockForOrder(savedOrder);
        if (cogsResult && cogsResult.totalCOGS > 0) {
          savedOrder.cogsAmount = cogsResult.totalCOGS;
        }
        const warningParts: string[] = [];
        if (cogsResult?.unmatchedItems?.length) {
          const uniqueUnmatched = Array.from(new Set(cogsResult.unmatchedItems)).slice(0, 4);
          warningParts.push(`اقلام بدون فرمول تولید/کالای مستقیم متصل (کسر نشدند): ${uniqueUnmatched.join('، ')}`);
        }
        if (cogsResult?.skippedMaterials?.length) {
          const uniqueSkipped = Array.from(new Set(cogsResult.skippedMaterials)).slice(0, 4);
          warningParts.push(`مواد بدون انبار مجاز (کسر نشدند): ${uniqueSkipped.join('، ')}`);
        }
        if (warningParts.length > 0) {
          setPosActionError(`فاکتور #${nextInvoiceNum} ثبت شد اما — ${warningParts.join(' | ')}`);
        }
      } catch (stockErr: any) {
        console.error('Failed to deduct production stock for order:', stockErr);
        setPosActionError(`فاکتور #${nextInvoiceNum} ثبت شد اما کسر موجودی انبار با خطا مواجه شد: ${stockErr?.message || 'خطای نامشخص'}`);
      }

      // Record financial transaction & update bank/cash balances
      try {
        await processOrderPayment(savedOrder);
      } catch (payErr) {
        console.error('Failed to process financial payment for order:', payErr);
      }

      // Record double-entry accounting journal voucher
      try {
        await recordSaleJournalEntry(savedOrder);
      } catch (journalErr) {
        console.error('Failed to record sale journal voucher:', journalErr);
      }

      // Set for printing (Customer Receipt + Kitchen Order Ticket without prices if enabled)
      setPrintMode(autoPrintKitchen ? 'both' : 'customer');
      setOrderToPrint(savedOrder);

      // If dine-in table, free up the table in database
      if (activeTab.tableNumber) {
        const tbl = await db.restaurantTables.where('number').equals(activeTab.tableNumber).first();
        if (tbl?.id) {
          await db.restaurantTables.update(tbl.id, { status: 'empty' });
        }
      }

      // Close or reset completed tab (and purge any duplicate tab referencing the same completed network order)
      const completedTempId = activeTab.networkOrderTempId;
      const completedNetId = activeTab.networkOrderId;
      setOpenTabs(prevTabs => {
        const remaining = prevTabs.filter(t => {
          if (t.id === activeTab.id) return false;
          if (completedTempId && t.networkOrderTempId === completedTempId) return false;
          if (completedNetId && t.networkOrderId === completedNetId) return false;
          return true;
        });
        if (remaining.length > 0) {
          setActiveTabId(remaining[0].id);
          return remaining;
        }
        const freshId = Date.now().toString();
        setActiveTabId(freshId);
        return [{
          id: freshId,
          title: 'سفارش 1',
          customerPhone: '',
          customerName: '',
          customerSubscriptionCode: '',
          customerAddress: '',
          items: [],
          discountType: 'none',
          discountValue: 0,
          taxEnabled: settings?.taxEnabled ?? false
        }];
      });
      setShowCartOnMobile(false);
      
    } catch (err: any) {
      console.error('Error saving order', err);
      setPosActionError(err?.message || 'خطا در ثبت سفارش');
    } finally {
      isFinalizingOrderRef.current = false;
    }
  };

  const handleAcceptNetworkOrder = async (netOrder: NetworkOrder, openPaymentImmediately = false) => {
    // Hard anti-double-invoicing guard: NEVER open an already invoiced order as a billable POS cart
    const check = await checkNetworkOrderInvoicedInDb(netOrder.tempId, netOrder.id);
    if (check.alreadyInvoiced) {
      setReviewingNetworkOrder(check.networkOrder || netOrder);
      return;
    }

    const existingTab = openTabs.find(
      t => (netOrder.tempId && t.networkOrderTempId === netOrder.tempId) || (netOrder.id && t.networkOrderId === netOrder.id)
    );

    if (netOrder.status === 'pending') {
      await updateNetworkOrderStatus(netOrder.id || 0, netOrder.tempId, 'accepted');
    }

    setReviewingNetworkOrder(null);

    if (existingTab) {
      setActiveTabId(existingTab.id);
      setShowCartOnMobile(true);
      if (openPaymentImmediately) {
        setTimeout(() => setIsPaymentModalOpen(true), 60);
      }
      return;
    }

    // Auto-enrich customer & loyalty club info from Customer Club DB
    const resolvedCustomer = resolveCustomerDetailsForOrder(netOrder, undefined, customers);

    const newTabTitle = netOrder.tableTitle || `میز ${netOrder.tableNumber}`;
    const newItems: OrderItem[] = netOrder.items.map(item => ({
      menuItemId: item.menuItemId,
      name: item.name,
      price: item.price,
      quantity: item.quantity,
      notes: item.note
    }));

    const firstEmptyDefault =
      openTabs.length === 1 &&
      openTabs[0].items.length === 0 &&
      !openTabs[0].tableNumber &&
      !openTabs[0].networkOrderTempId &&
      !openTabs[0].customerPhone;

    // Resolve discount (from incoming order or customer's default special discount)
    const fallbackMemberDiscount = getCustomerDefaultDiscount(resolvedCustomer.customer);
    const hasNetDiscount =
      netOrder.discountType &&
      netOrder.discountType !== 'none' &&
      Number(netOrder.discountValue || 0) > 0;
    const resolvedDiscountType: 'none' | 'percent' | 'amount' = hasNetDiscount
      ? (netOrder.discountType as 'percent' | 'amount')
      : fallbackMemberDiscount
      ? fallbackMemberDiscount.discountType
      : 'none';
    const resolvedDiscountValue = hasNetDiscount
      ? Number(netOrder.discountValue || 0)
      : fallbackMemberDiscount
      ? fallbackMemberDiscount.discountValue
      : 0;

    const resolvedPreferredPayment: OpenTab['preferredPaymentMethod'] =
      netOrder.paymentMethod === 'credit'
        ? 'credit'
        : netOrder.paymentMethod === 'wallet'
        ? 'wallet'
        : undefined;

    const newTabId = firstEmptyDefault ? openTabs[0].id : Date.now().toString();
    const builtTab: OpenTab = {
      id: newTabId,
      title: newTabTitle,
      customerId: resolvedCustomer.customer?.id,
      customerPhone: resolvedCustomer.phone || netOrder.customerPhone || '',
      customerName: resolvedCustomer.name || netOrder.customerName || '',
      customerSubscriptionCode: resolvedCustomer.subscriptionCode || netOrder.customerSubscriptionCode || '',
      customerAddress: resolvedCustomer.address || '',
      tableNumber: netOrder.tableNumber,
      tableTitle: netOrder.tableTitle,
      waiterName: netOrder.waiterName,
      networkOrderId: netOrder.id,
      networkOrderTempId: netOrder.tempId,
      notes: netOrder.notes,
      items: newItems,
      discountType: resolvedDiscountType,
      discountValue: resolvedDiscountValue,
      taxEnabled: netOrder.taxEnabled !== undefined ? Boolean(netOrder.taxEnabled) : (settings?.taxEnabled ?? false),
      preferredPaymentMethod: resolvedPreferredPayment,
      appliedCustomerDiscountKey: resolvedCustomer.customer?.id ? String(resolvedCustomer.customer.id) : undefined
    };

    if (firstEmptyDefault) {
      setOpenTabs([builtTab]);
    } else {
      setOpenTabs(prev => [...prev, builtTab]);
    }
    setActiveTabId(newTabId);
    setShowCartOnMobile(true);

    if (openPaymentImmediately) {
      setTimeout(() => setIsPaymentModalOpen(true), 80);
    }
  };

  const handleRejectNetworkOrder = async (netOrder: NetworkOrder) => {
    const check = await checkNetworkOrderInvoicedInDb(netOrder.tempId, netOrder.id);
    if (check.alreadyInvoiced) {
      setReviewingNetworkOrder(check.networkOrder || netOrder);
      return;
    }
    await updateNetworkOrderStatus(netOrder.id || 0, netOrder.tempId, 'rejected');
    setReviewingNetworkOrder(null);
  };

  // Handle queued order handed off from Notifications, Tables, or Live Alert Toast
  useEffect(() => {
    if (!queuedNetworkOrder) return;
    let cancelled = false;

    const processQueued = async () => {
      const check = await checkNetworkOrderInvoicedInDb(queuedNetworkOrder.tempId, queuedNetworkOrder.id);
      const latest: NetworkOrder = check.networkOrder || queuedNetworkOrder;

      if (cancelled) return;
      onConsumeQueuedNetworkOrder?.();

      if (check.alreadyInvoiced || latest.status === 'completed' || latest.status === 'rejected') {
        setReviewingNetworkOrder(latest);
      } else if (latest.status === 'pending') {
        setReviewingNetworkOrder(latest);
      } else if (latest.status === 'accepted') {
        await handleAcceptNetworkOrder(latest, false);
      } else {
        setReviewingNetworkOrder(latest);
      }
    };

    processQueued();
    return () => {
      cancelled = true;
    };
  }, [queuedNetworkOrder]);

  // Keep highlighted menu item index within bounds when filters change
  useEffect(() => {
    setHighlightedMenuIdx(0);
  }, [searchQuery, activeCategoryId]);

  // Smoothly scroll highlighted menu card into view during keyboard navigation
  useEffect(() => {
    if (!isKeyboardNavActive && !searchQuery.trim()) return;
    const container = menuGridRef.current;
    if (!container) return;
    const card = container.querySelector<HTMLElement>(`[data-pos-menu-idx="${highlightedMenuIdx}"]`);
    if (card) {
      card.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    }
  }, [highlightedMenuIdx, isKeyboardNavActive, searchQuery]);

  // POS global keyboard shortcuts (when no modal/drawer is open)
  useEffect(() => {
    const onPosKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;

      // Escape closes keyboard help popover, customer dropdown, or clears search/nav highlight
      if (e.key === 'Escape') {
        if (showKeyboardHelp) {
          e.preventDefault();
          setShowKeyboardHelp(false);
          return;
        }
        if (reviewingNetworkOrder) {
          e.preventDefault();
          setReviewingNetworkOrder(null);
          return;
        }
        if (showCustomerDropdown) {
          e.preventDefault();
          setShowCustomerDropdown(false);
          return;
        }
        if (searchQuery) {
          e.preventDefault();
          setSearchQuery('');
          setHighlightedMenuIdx(0);
          return;
        }
        if (isKeyboardNavActive) {
          e.preventDefault();
          setIsKeyboardNavActive(false);
          return;
        }
      }

      if (isPaymentModalOpen || isDailySalesOpen || isCategoryModalOpen || !!editingOrder || !!reviewingNetworkOrder || findTopmostModalOverlay()) {
        return;
      }

      // F1 or '?' (outside typing targets) toggles keyboard shortcuts guide
      if (e.key === 'F1' || (e.key === '?' && !isTypingTarget(e.target))) {
        e.preventDefault();
        setShowKeyboardHelp(prev => !prev);
        return;
      }

      if (e.key === 'F2' || (e.key === '/' && !isTypingTarget(e.target))) {
        e.preventDefault();
        setShowKeyboardHelp(false);
        setShowCartOnMobile(false);
        setIsKeyboardNavActive(true);
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }

      if (e.key === 'F3') {
        e.preventDefault();
        setShowKeyboardHelp(false);
        setShowCartOnMobile(true);
        setTimeout(() => {
          customerPhoneRef.current?.focus();
          customerPhoneRef.current?.select();
        }, 30);
        return;
      }

      if (e.key === 'F4') {
        e.preventDefault();
        setShowKeyboardHelp(false);
        setDailySalesInitialTab('orders');
        setIsDailySalesOpen(prev => !prev);
        return;
      }

      if (e.key === 'F8') {
        e.preventDefault();
        setShowKeyboardHelp(false);
        handleNewTab();
        return;
      }

      if (e.key === 'F9') {
        e.preventDefault();
        setShowKeyboardHelp(false);
        if (can('pos_checkout') && activeTab.items.length > 0 && !activeTabInvoicedInfo.alreadyInvoiced) {
          handleCheckout();
        }
        return;
      }

      // Alt + ArrowRight / ArrowLeft cycles open order tabs
      if (e.altKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && openTabs.length > 1) {
        e.preventDefault();
        const idx = openTabs.findIndex(t => t.id === activeTabId);
        const delta = e.key === 'ArrowLeft' ? 1 : -1;
        const nextIdx = (idx + delta + openTabs.length) % openTabs.length;
        setActiveTabId(openTabs[nextIdx].id);
        return;
      }

      // Ctrl+Enter anywhere on main POS screen (outside modals) triggers checkout if cart has items
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        if (can('pos_checkout') && activeTab.items.length > 0 && !activeTabInvoicedInfo.alreadyInvoiced) {
          e.preventDefault();
          setShowKeyboardHelp(false);
          handleCheckout();
        }
        return;
      }

      // Global Up/Down + Enter menu item selection (when not typing in another field)
      if (!isTypingTarget(e.target) && !e.altKey && !e.ctrlKey && !e.metaKey && displayedMenuItems.length > 0) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setIsKeyboardNavActive(true);
          setHighlightedMenuIdx(prev => (isKeyboardNavActive ? (prev + 1) % displayedMenuItems.length : 0));
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          setIsKeyboardNavActive(true);
          setHighlightedMenuIdx(prev =>
            isKeyboardNavActive
              ? (prev - 1 + displayedMenuItems.length) % displayedMenuItems.length
              : displayedMenuItems.length - 1
          );
          return;
        }
        if (e.key === 'Enter' && isKeyboardNavActive) {
          e.preventDefault();
          const target = displayedMenuItems[highlightedMenuIdx] || displayedMenuItems[0];
          if (target && !activeTabInvoicedInfo.alreadyInvoiced) {
            handleAddItem(target);
          }
          return;
        }
      }

      // '+' or '-' (including NumpadAdd/NumpadSubtract) outside typing inputs adjusts quantity of the last item in cart
      if (!isTypingTarget(e.target) && activeTab.items.length > 0 && !activeTabInvoicedInfo.alreadyInvoiced) {
        const lastItem = activeTab.items[activeTab.items.length - 1];
        if (e.key === '+' || e.key === '=' || e.code === 'NumpadAdd') {
          e.preventDefault();
          handleAdjustQuantity(lastItem.menuItemId, 1);
          return;
        }
        if (e.key === '-' || e.code === 'NumpadSubtract') {
          e.preventDefault();
          handleAdjustQuantity(lastItem.menuItemId, -1);
          return;
        }
      }
    };

    window.addEventListener('keydown', onPosKeyDown);
    return () => window.removeEventListener('keydown', onPosKeyDown);
  }, [
    isPaymentModalOpen,
    isDailySalesOpen,
    isCategoryModalOpen,
    editingOrder,
    reviewingNetworkOrder,
    showKeyboardHelp,
    showCustomerDropdown,
    searchQuery,
    isKeyboardNavActive,
    highlightedMenuIdx,
    displayedMenuItems,
    activeTab,
    activeTabInvoicedInfo.alreadyInvoiced,
    openTabs,
    activeTabId,
    can
  ]);

  return (
    <div ref={posRootRef} data-kbd-scope="true" className="flex-1 min-w-0 max-w-full flex flex-col h-full bg-slate-50 relative overflow-hidden">
      
      {/* Hidden Receipt + Kitchen Ticket Bundle for Printing */}
      <div style={{ position: 'absolute', top: '-9999px', left: '-9999px' }} className="print:block">
        {orderToPrint && settings && (
          <ReceiptPrintBundle 
            ref={receiptRef} 
            order={orderToPrint} 
            settings={settings} 
            mode={printMode}
          />
        )}
      </div>

      {/* Top Tabs Bar + Today's Sales Button */}
      <div className="bg-white/90 backdrop-blur-xl border-b border-black/[0.06] flex items-center justify-between px-2 sm:px-3 py-1.5 sm:py-2 gap-1.5 sm:gap-2 shrink-0 z-30">
        <div className="flex items-center gap-1 sm:gap-1.5 overflow-x-auto scrollbar-none min-w-0 flex-1">
          {openTabs.map(tab => (
            <div 
              key={tab.id}
              onClick={() => setActiveTabId(tab.id)}
              className={`flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3.5 py-1 sm:py-1.5 min-h-[32px] sm:min-h-[34px] rounded-xl cursor-pointer min-w-[82px] sm:min-w-[130px] shrink-0 transition-all duration-150 border active:scale-[0.98] ${
                activeTabId === tab.id 
                  ? 'bg-white text-neutral-900 border-black/[0.08] shadow-[0_1px_3px_rgba(0,0,0,0.08),0_1px_2px_rgba(0,0,0,0.04)] font-semibold' 
                  : 'bg-black/[0.03] text-neutral-500 border-transparent hover:bg-black/[0.06] font-medium'
              }`}
            >
              <span className="text-[11px] sm:text-xs flex-1 whitespace-nowrap">{tab.title}</span>
              <span className="bg-black/[0.06] px-1 sm:px-1.5 py-0.2 rounded-md text-[10px] font-mono font-bold tabular-nums">{tab.items.length}</span>
              <button 
                onClick={(e) => handleCloseTab(tab.id, e)}
                className="hover:bg-[#FF3B30]/10 hover:text-[#FF3B30] rounded-lg p-0.5 transition-colors cursor-pointer"
              >
                <X size={12} />
              </button>
            </div>
          ))}
          <button 
            onClick={handleNewTab}
            className="w-8 h-8 flex items-center justify-center text-neutral-500 hover:text-neutral-900 bg-black/[0.03] hover:bg-black/[0.07] rounded-xl transition-all shrink-0 cursor-pointer active:scale-95"
            title="سفارش جدید (F8)"
          >
            <Plus size={15} />
          </button>
        </div>

        {/* Keyboard Help + Today's Sales Quick Access Button */}
        <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setShowKeyboardHelp(prev => !prev)}
            className={`hidden sm:flex items-center gap-1 px-2.5 py-1.5 min-h-[36px] rounded-xl text-xs font-semibold transition-all cursor-pointer border ${
              showKeyboardHelp
                ? 'bg-[#007AFF] text-white border-[#007AFF] shadow-sm'
                : 'bg-black/[0.04] hover:bg-black/[0.08] text-neutral-700 border-transparent'
            }`}
            title="راهنمای کلیدهای میانبر صندوق بدون نیاز به موس (F1)"
          >
            <Keyboard size={14} className={showKeyboardHelp ? 'text-white' : 'text-[#007AFF]'} />
            <span className="hidden xl:inline">کیبورد</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setDailySalesInitialTab('orders');
              setIsDailySalesOpen(true);
            }}
            className="shrink-0 flex items-center justify-center gap-1 sm:gap-2 px-2 sm:px-3 py-1 sm:py-1.5 min-h-[32px] sm:min-h-[36px] rounded-xl bg-emerald-50 hover:bg-emerald-100/80 text-emerald-800 border border-emerald-200/80 transition-all cursor-pointer active:scale-[0.98]"
            title="مشاهده لیست دونه به دونه فروش‌های امروز و چاپ مجدد فیش (F4)"
          >
            <ClipboardList size={15} className="text-emerald-600 shrink-0" />
            <span className="hidden sm:inline text-xs font-bold whitespace-nowrap">فروش امروز</span>
            <span className="px-1.5 py-0.5 rounded-md bg-emerald-600 text-white text-[10px] sm:text-[11px] font-mono font-bold tabular-nums">
              {todaySummary.count}
            </span>
            <span className="hidden md:inline text-xs font-mono font-bold text-emerald-700 tabular-nums border-r border-emerald-200 pr-2">
              {formatPosCurrency(todaySummary.total)}
            </span>
          </button>

          {(can('pos_checkout') || can('pos_view_daily_sales')) && (
            <button
              type="button"
              onClick={() => {
                setDailySalesInitialTab('closing');
                setIsDailySalesOpen(true);
              }}
              className="shrink-0 flex items-center justify-center gap-1.5 w-8 sm:w-auto px-0 sm:px-3 py-1 sm:py-1.5 min-h-[32px] sm:min-h-[36px] rounded-xl bg-neutral-900 hover:bg-neutral-800 text-white border border-neutral-800 transition-all cursor-pointer active:scale-[0.98]"
              title="بستن صندوق روزانه و مشاهده مانده هر کارت / بانک و جمع با صندوق"
              aria-label="بستن صندوق"
            >
              <Lock size={14} className="text-[#34C759] shrink-0" />
              <span className="hidden sm:inline text-xs font-bold whitespace-nowrap">بستن صندوق</span>
            </button>
          )}
        </div>
      </div>

      {/* Network Incoming Orders Alert Banner */}
      {pendingNetworkOrders && pendingNetworkOrders.length > 0 && (
        <div className="bg-gradient-to-r from-amber-500 via-amber-600 to-orange-600 text-white px-4 py-2 flex flex-wrap items-center justify-between gap-2 shadow-sm shrink-0 animate-in fade-in">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="p-1 rounded-lg bg-white/20 animate-bounce">
              <BellRing size={15} />
            </span>
            <span className="text-xs font-semibold">
              {pendingNetworkOrders.length} سفارش جدید در انتظار تایید:
            </span>
            {pendingNetworkOrders.slice(0, 3).map((ord) => (
              <button
                key={ord.id || ord.tempId}
                type="button"
                onClick={() => setReviewingNetworkOrder(ord)}
                className="text-xs font-bold bg-black/20 hover:bg-black/35 px-2.5 py-0.5 rounded-full transition-colors cursor-pointer"
                title="کلیک برای باز کردن و بررسی جزئیات این سفارش"
              >
                {ord.tableTitle || `میز ${ord.tableNumber}`} ({ord.items.length} قلم)
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setReviewingNetworkOrder(pendingNetworkOrders[0])}
              className="bg-white/20 hover:bg-white/30 text-white px-3 py-1 rounded-xl text-xs font-semibold cursor-pointer transition-all"
            >
              بررسی جزئیات
            </button>
            <button
              type="button"
              onClick={() => handleAcceptNetworkOrder(pendingNetworkOrders[0])}
              className="bg-white text-amber-950 hover:bg-amber-50 px-3.5 py-1 rounded-xl text-xs font-semibold shadow-xs cursor-pointer active:scale-95 transition-all flex items-center gap-1.5"
            >
              <Tablet size={13} />
              <span>تایید و انتقال به تب فاکتور</span>
            </button>
          </div>
        </div>
      )}

      {/* Closed Fiscal Year Notice or Inline POS Error */}
      {isClosedYear && activeFiscalYear && (
        <div className="bg-amber-50 border-b border-amber-200 px-4 py-2 text-amber-900 text-xs font-bold flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2">
            <Lock size={14} className="text-amber-600 shrink-0" />
            <span>
              سال مالی انتخاب‌شده ({activeFiscalYear.title}) بسته شده است. برای ثبت سفارش جدید، از نوار بالا سال مالی باز را انتخاب کنید.
            </span>
          </div>
        </div>
      )}

      {posActionError && (
        <div className="bg-rose-50 border-b border-rose-200 px-4 py-2.5 text-rose-800 text-xs font-bold flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2">
            <AlertTriangle size={15} className="text-rose-600 shrink-0" />
            <span>{posActionError}</span>
          </div>
          <button
            type="button"
            onClick={() => setPosActionError(null)}
            className="p-1 rounded-lg hover:bg-rose-100 text-rose-700 cursor-pointer"
            aria-label="بستن پیام خطا"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Main Area */}
      <div className="flex-1 min-h-0 flex overflow-hidden min-w-0 max-w-full">
        
        {/* Left/Main Area: Menu Selection */}
        <div className={`flex-1 min-h-0 flex flex-col min-w-0 overflow-hidden ${showCartOnMobile ? 'hidden lg:flex' : 'flex'}`}>
          {/* Search & Categories Bar */}
          {/* Search & Categories Bar */}
          <div className="p-2.5 sm:p-4 bg-white/80 backdrop-blur-md border-b border-black/[0.06] shrink-0 space-y-2 sm:space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="relative flex-1 min-w-0 max-w-md">
                <Search className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-400 pointer-events-none" size={16} />
                <input 
                  ref={searchInputRef}
                  type="text"
                  data-kbd-custom-enter="true"
                  placeholder="جستجوی نام غذا و نوشیدنی..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onFocus={() => setIsKeyboardNavActive(true)}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown' && displayedMenuItems.length > 0) {
                      e.preventDefault();
                      setIsKeyboardNavActive(true);
                      setHighlightedMenuIdx(prev => (prev + 1) % displayedMenuItems.length);
                    } else if (e.key === 'ArrowUp' && displayedMenuItems.length > 0) {
                      e.preventDefault();
                      setIsKeyboardNavActive(true);
                      setHighlightedMenuIdx(prev => (prev - 1 + displayedMenuItems.length) % displayedMenuItems.length);
                    } else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
                      if (displayedMenuItems.length > 0) {
                        e.preventDefault();
                        const target = displayedMenuItems[highlightedMenuIdx] || displayedMenuItems[0];
                        if (target && !activeTabInvoicedInfo.alreadyInvoiced) {
                          handleAddItem(target);
                          e.currentTarget.select();
                        }
                      }
                    } else if (e.key === 'Escape') {
                      if (searchQuery) {
                        e.preventDefault();
                        e.stopPropagation();
                        setSearchQuery('');
                        setHighlightedMenuIdx(0);
                      } else {
                        e.currentTarget.blur();
                        setIsKeyboardNavActive(false);
                      }
                    }
                  }}
                  className="w-full pr-9 pl-3 sm:pl-16 py-2 bg-black/[0.04] border border-black/[0.04] focus:bg-white focus:border-[#007AFF] focus:ring-2 focus:ring-[#007AFF]/20 rounded-xl text-xs text-neutral-900 outline-none transition-all placeholder:text-neutral-400 font-medium"
                />
                {searchQuery ? (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setHighlightedMenuIdx(0);
                    }}
                    className="absolute left-2 top-1/2 -translate-y-1/2 p-1 text-neutral-400 hover:text-neutral-700 cursor-pointer"
                    aria-label="پاک کردن جستجو"
                  >
                    <X size={14} />
                  </button>
                ) : (
                  <span className="hidden sm:flex items-center absolute left-2.5 top-1/2 -translate-y-1/2 text-[10px] font-mono text-neutral-400 bg-white/80 border border-black/[0.06] px-1.5 py-0.5 rounded-md pointer-events-none">
                    F2
                  </span>
                )}
              </div>

              {/* Action Buttons: Reorder Mode Toggle + Manage Categories */}
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setIsReorderMode(!isReorderMode)}
                  className={`px-2.5 sm:px-3 py-1.5 min-h-[36px] rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer ${
                    isReorderMode 
                      ? 'bg-amber-500 text-white shadow-[0_2px_8px_rgba(245,158,11,0.3)] animate-pulse' 
                      : 'bg-black/[0.04] hover:bg-black/[0.08] text-neutral-700'
                  }`}
                  title="تغییر حالت چیدمان و درگ کالاها"
                >
                  <Move size={14} />
                  <span className="hidden sm:inline">{isReorderMode ? 'اتمام چیدمان' : 'چیدمان و درگ'}</span>
                </button>

                {can('menu_edit') && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingCategory(null);
                      setCategoryNameInput('');
                      setIsCategoryModalOpen(true);
                    }}
                    className="px-2.5 sm:px-3 py-1.5 min-h-[36px] rounded-xl text-xs font-semibold bg-[#007AFF]/10 hover:bg-[#007AFF]/20 text-[#007AFF] flex items-center gap-1.5 transition-all cursor-pointer"
                    title="افزودن، ویرایش و حذف دسته‌بندی‌ها"
                  >
                    <Layers size={14} />
                    <span className="sm:hidden">دسته‌ها</span>
                    <span className="hidden sm:inline">مدیریت دسته‌ها</span>
                  </button>
                )}
              </div>
            </div>

            {/* Reorder active banner */}
            {isReorderMode && (
              <div className="p-2.5 bg-amber-50 border border-amber-200/80 rounded-xl text-amber-900 text-xs flex flex-wrap items-center justify-between gap-2 animate-in fade-in">
                <div className="flex items-center gap-2">
                  <GripVertical size={16} className="text-amber-600 shrink-0" />
                  <span>
                    <strong>حالت چیدمان:</strong> <span className="hidden sm:inline">کالاها را با درگ‌کردن جابجا کنید یا روی «اولین» بزنید.</span><span className="sm:hidden">با دکمه‌های فلش روی کارت‌ها جابجا کنید.</span>
                  </span>
                </div>
                <button
                  onClick={() => setIsReorderMode(false)}
                  className="px-2.5 py-1 bg-amber-600 text-white rounded-lg text-[11px] font-bold hover:bg-amber-700 cursor-pointer shrink-0"
                >
                  ذخیره و اتمام
                </button>
              </div>
            )}
            
            {!searchQuery && (
              <div className="flex flex-nowrap lg:flex-wrap items-center gap-1.5 sm:gap-2 overflow-x-auto lg:overflow-visible scrollbar-none pb-0.5 -mx-2.5 px-2.5 sm:mx-0 sm:px-0">
                <button
                  type="button"
                  onClick={() => setActiveCategoryId(null)}
                  className={`shrink-0 min-h-[32px] sm:min-h-[38px] px-2.5 sm:px-4 py-1 sm:py-2 rounded-xl text-xs sm:text-sm whitespace-nowrap transition-all duration-150 active:scale-[0.98] cursor-pointer flex items-center gap-1.5 border ${
                    activeCategoryId === null 
                      ? 'bg-[#007AFF] text-white border-[#007AFF] font-bold shadow-[0_2px_10px_rgba(0,122,255,0.28)]' 
                      : 'bg-white border-black/[0.08] text-neutral-800 hover:border-[#007AFF]/40 hover:bg-blue-50/40 font-semibold'
                  }`}
                >
                  <span>همه منو</span>
                  <span className={`text-[11px] font-mono tabular-nums ${activeCategoryId === null ? 'text-white/85' : 'text-neutral-400'}`}>
                    ({(allMenuItems || []).filter(m => m.isActive).length})
                  </span>
                </button>

                {sortedCategories.map((cat, idx) => {
                  const catItemCount = (allMenuItems || []).filter(m => m.isActive && Number(m.categoryId) === Number(cat.id)).length;
                  const isActive = activeCategoryId === cat.id;
                  const hiddenOnDesktopOverflow = !showAllPosCategories && idx >= 12;
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setActiveCategoryId(cat.id!)}
                      className={`shrink-0 min-h-[32px] sm:min-h-[38px] px-2.5 sm:px-3.5 py-1 sm:py-2 rounded-xl text-xs sm:text-sm whitespace-nowrap transition-all duration-150 active:scale-[0.98] cursor-pointer ${hiddenOnDesktopOverflow ? 'flex lg:hidden' : 'flex'} items-center gap-1.5 group/btn border ${
                        isActive
                          ? 'bg-[#007AFF] text-white border-[#007AFF] font-bold shadow-[0_2px_10px_rgba(0,122,255,0.28)]'
                          : 'bg-white border-black/[0.08] text-neutral-800 hover:border-[#007AFF]/40 hover:bg-blue-50/40 font-semibold'
                      }`}
                    >
                      <span>{cat.name}</span>
                      <span className={`text-[11px] font-mono tabular-nums ${isActive ? 'text-white/85' : 'text-neutral-400'}`}>
                        ({catItemCount})
                      </span>
                      {can('menu_edit') && (
                        <span 
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingCategory(cat);
                            setCategoryNameInput(cat.name);
                            setIsCategoryModalOpen(true);
                          }}
                          className={`hidden sm:inline-flex p-0.5 rounded opacity-0 group-hover/btn:opacity-100 transition-opacity ${
                            isActive ? 'hover:bg-white/20 text-white' : 'hover:bg-black/10 text-neutral-500'
                          }`}
                          title="ویرایش یا حذف این دسته"
                        >
                          <Edit2 size={11} />
                        </span>
                      )}
                    </button>
                  );
                })}

                {sortedCategories.length > 12 && (
                  <button
                    type="button"
                    onClick={() => setShowAllPosCategories(prev => !prev)}
                    className="hidden lg:inline-flex shrink-0 min-h-[38px] px-3 py-2 rounded-xl text-xs font-bold text-[#007AFF] bg-[#007AFF]/10 hover:bg-[#007AFF]/15 transition-colors cursor-pointer items-center"
                  >
                    {showAllPosCategories ? 'نمایش کمتر' : `سایر دسته‌ها (+${sortedCategories.length - 12})`}
                  </button>
                )}

                {can('menu_edit') && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingCategory(null);
                      setCategoryNameInput('');
                      setIsCategoryModalOpen(true);
                    }}
                    className="shrink-0 min-h-[32px] sm:min-h-[38px] px-2.5 sm:px-3 py-1 sm:py-2 rounded-xl text-xs whitespace-nowrap bg-black/[0.04] hover:bg-black/[0.08] text-[#007AFF] font-semibold flex items-center gap-1 transition-all cursor-pointer border border-dashed border-[#007AFF]/30"
                    title="افزودن دسته‌بندی جدید"
                  >
                    <Plus size={14} />
                    <span>دسته جدید</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Menu Items Grid */}
          <div ref={menuGridRef} className="flex-1 min-h-0 p-2.5 sm:p-4 pb-24 lg:pb-4 overflow-y-auto scrollbar-none">
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-2.5 sm:gap-3.5">
              {displayedMenuItems.map((item, idx) => {
                const isDraggingThis = draggedItemId === item.id;
                const isDragOverThis = dragOverItemId === item.id;
                const isKbdHighlighted = idx === highlightedMenuIdx && (isKeyboardNavActive || searchQuery.trim().length > 0);
                const cartQty = activeTab.items.find(i => i.menuItemId === item.id)?.quantity || 0;
                return (
                  <div
                    key={item.id}
                    data-pos-menu-idx={idx}
                    draggable={isReorderMode}
                    onDragStart={(e) => {
                      if (!isReorderMode) return;
                      e.dataTransfer.setData('text/plain', String(item.id));
                      setDraggedItemId(item.id!);
                    }}
                    onDragOver={(e) => {
                      if (!isReorderMode) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                    }}
                    onDragEnter={() => {
                      if (isReorderMode && draggedItemId && draggedItemId !== item.id) {
                        setDragOverItemId(item.id!);
                      }
                    }}
                    onDragLeave={() => {
                      if (dragOverItemId === item.id) setDragOverItemId(null);
                    }}
                    onDrop={(e) => {
                      if (!isReorderMode) return;
                      e.preventDefault();
                      handleItemDrop(item.id!);
                    }}
                    onClick={() => {
                      if (!isReorderMode) {
                        setHighlightedMenuIdx(idx);
                        handleAddItem(item);
                      }
                    }}
                    className={`bg-white rounded-2xl border transition-all text-right flex flex-col min-h-[164px] h-auto sm:h-52 overflow-hidden group cursor-pointer relative select-none ${
                      isDragOverThis 
                        ? 'border-[#007AFF] ring-2 ring-[#007AFF]/40 bg-blue-50/40 scale-[1.03] z-10' 
                        : isDraggingThis
                        ? 'opacity-40 border-dashed border-neutral-300'
                        : isKbdHighlighted
                        ? 'border-[#007AFF] ring-2 ring-[#007AFF]/45 bg-blue-50/20 shadow-[0_4px_16px_rgba(0,122,255,0.18)]'
                        : cartQty > 0
                        ? 'border-[#007AFF]/60 ring-1 ring-[#007AFF]/20 shadow-[0_2px_10px_rgba(0,122,255,0.1)] active:scale-[0.98]'
                        : 'border-black/[0.06] shadow-[0_1px_3px_rgba(0,0,0,0.02),0_4px_12px_rgba(0,0,0,0.02)] hover:shadow-[0_4px_16px_rgba(0,0,0,0.06)] hover:border-black/[0.1] active:scale-[0.98]'
                    }`}
                  >
                    {/* Live Cart Quantity Badge (always visible when item is in cart) */}
                    {cartQty > 0 && !isReorderMode && (
                      <div className="absolute top-2 right-2 z-20 min-w-[24px] h-6 px-1.5 rounded-full bg-[#007AFF] text-white text-[11px] font-mono font-bold flex items-center justify-center shadow-md pointer-events-none">
                        ×{cartQty}
                      </div>
                    )}

                    {/* Top control badge / Drag Handle / Move to First */}
                    <div className={`absolute top-2 right-2 left-2 items-center justify-between z-10 pointer-events-auto ${isReorderMode ? 'flex' : 'hidden sm:flex'}`}>
                      <div className={`flex items-center gap-1 bg-black/45 backdrop-blur-xs text-white px-1.5 py-0.5 rounded-lg text-[10px] font-mono shadow-xs ${cartQty > 0 && !isReorderMode ? 'opacity-0 group-hover:opacity-100 transition-opacity' : ''}`}>
                        <GripVertical size={12} className="cursor-grab active:cursor-grabbing text-white/90" />
                        <span>#{idx + 1}</span>
                      </div>

                      {/* Move to First button */}
                      {idx > 0 && (
                        <button
                          type="button"
                          onClick={(e) => handleMoveItemToTop(item, e)}
                          className="bg-white/95 hover:bg-white text-[#007AFF] hover:text-[#0062cc] px-1.5 py-0.5 rounded-lg text-[10px] font-bold shadow-xs flex items-center gap-1 transition-all cursor-pointer opacity-90 group-hover:opacity-100"
                          title="انتقال سریع این کالا به اولین جایگاه (ابتدای منو)"
                        >
                          <ArrowUpToLine size={12} />
                          <span className="text-[9px]">اولین</span>
                        </button>
                      )}
                    </div>

                    <div className="h-24 sm:h-28 w-full bg-neutral-100/70 shrink-0 overflow-hidden relative">
                      {item.image ? (
                        <img src={item.image} alt={item.name} loading="lazy" className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300" />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-neutral-300">
                          <ReceiptIcon size={26} />
                        </div>
                      )}
                    </div>

                    <div className="p-2.5 sm:p-3 flex flex-col flex-1 justify-between gap-1">
                      <div>
                        <span className="font-semibold text-xs text-neutral-900 line-clamp-2 sm:line-clamp-1 leading-tight">{item.name}</span>
                        {(() => {
                          const rec = allRecipes.find(r => r.menuItemId === item.id);
                          const ing = getMenuItemIngredients(item, rec);
                          return ing ? (
                            <span className="hidden sm:block text-[10px] text-neutral-400 line-clamp-1 mt-0.5 leading-snug font-normal" title={ing}>
                              {ing}
                            </span>
                          ) : null;
                        })()}
                      </div>

                      <div className="flex items-center justify-between mt-auto pt-0.5">
                        <span className="text-[#007AFF] font-bold text-xs font-mono tabular-nums">{formatPosCurrency(item.price)}</span>
                        
                        {/* Step Move Buttons when in reorder mode */}
                        {isReorderMode && (
                          <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                            <button
                              type="button"
                              onClick={(e) => handleMoveItemStep(item, -1, e)}
                              disabled={idx === 0}
                              className="p-1 rounded bg-black/[0.04] hover:bg-black/[0.08] disabled:opacity-20 text-neutral-700 transition-colors"
                              title="یک پله جلوتر"
                            >
                              <ArrowRight size={12} />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => handleMoveItemStep(item, 1, e)}
                              disabled={idx === displayedMenuItems.length - 1}
                              className="p-1 rounded bg-black/[0.04] hover:bg-black/[0.08] disabled:opacity-20 text-neutral-700 transition-colors"
                              title="یک پله عقب‌تر"
                            >
                              <ArrowLeft size={12} />
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
              {displayedMenuItems.length === 0 && (
                <div className="col-span-full py-16 text-center text-neutral-400">
                  <ReceiptIcon size={44} className="mx-auto mb-3 opacity-20" />
                  <p className="text-xs font-medium">غذایی در این بخش یافت نشد.</p>
                </div>
              )}
            </div>
          </div>

          {/* Floating Mobile Cart summary bar */}
          {!showCartOnMobile && activeTab.items.length > 0 && (
            <div className="lg:hidden px-3.5 py-2.5 bg-white/95 backdrop-blur-xl border-t border-black/[0.08] shadow-[0_-4px_16px_rgba(0,0,0,0.06)] flex justify-between items-center gap-3 z-30 shrink-0">
              <div className="flex flex-col text-right min-w-0">
                <span className="text-[10px] text-neutral-500 font-medium">جمع سبد خرید ({activeTab.items.reduce((sum, i) => sum + i.quantity, 0)} قلم)</span>
                <span className="font-bold text-[#007AFF] text-base font-mono tabular-nums truncate">{formatPosCurrency(activeTabTotal)}</span>
              </div>
              <button
                type="button"
                onClick={() => setShowCartOnMobile(true)}
                className="min-h-[44px] bg-[#007AFF] hover:bg-[#0062cc] active:scale-[0.98] text-white px-4 rounded-xl font-bold text-xs flex items-center gap-1.5 shrink-0 shadow-sm cursor-pointer transition-all"
              >
                <span>مشاهده سبد و تسویه</span>
                <ArrowLeft size={15} />
              </button>
            </div>
          )}
        </div>

        {/* Right Area: Cart/Order Details (Apple Glass Panel) */}
        <div className={`w-full lg:w-[325px] xl:w-[345px] bg-white/90 backdrop-blur-xl border-r border-black/[0.06] flex flex-col h-full min-h-0 shadow-[4px_0_20px_rgba(0,0,0,0.02)] shrink-0 z-20 ${showCartOnMobile ? 'flex' : 'hidden lg:flex'}`}>
          
          <div className="p-3 sm:p-3.5 border-b border-black/[0.04] shrink-0 space-y-2 sm:space-y-2.5">
            <div className="flex justify-between items-center gap-2">
              <h2 className="text-sm sm:text-base font-semibold text-neutral-900 truncate">سبد خرید ({activeTab.title})</h2>
              <button
                type="button"
                onClick={() => setShowCartOnMobile(false)}
                className="lg:hidden bg-black/[0.05] hover:bg-black/[0.09] active:scale-95 text-neutral-800 px-3 py-1.5 min-h-[36px] rounded-xl text-xs font-semibold flex items-center gap-1 transition-all shrink-0 cursor-pointer"
              >
                <ArrowRight size={14} />
                <span>بازگشت به منو</span>
              </button>
            </div>

            {/* Mobile Collapsible Summary Toggle for Table & Customer Details */}
            <button
              type="button"
              onClick={() => setShowMobileCustomerDetails(prev => !prev)}
              className="lg:hidden w-full flex items-center justify-between gap-2 px-3 py-2 min-h-[40px] rounded-xl bg-black/[0.03] border border-black/[0.05] text-xs cursor-pointer active:scale-[0.99] transition-all"
            >
              <div className="flex items-center gap-2 min-w-0">
                <UserCheck size={14} className="text-[#007AFF] shrink-0" />
                <span className="font-semibold text-neutral-800 truncate">
                  {activeTab.tableTitle || (activeTab.tableNumber ? `میز ${activeTab.tableNumber}` : 'حضوری')}
                  {(activeTab.customerName || activeTab.customerPhone) ? ` • ${activeTab.customerName || activeTab.customerPhone}` : ' • انتخاب میز و مشتری'}
                </span>
                {settings?.requireCustomerPhone && !activeTab.customerPhone && (
                  <span className="w-2 h-2 rounded-full bg-[#FF3B30] shrink-0" title="شماره موبایل اجباری است" />
                )}
              </div>
              <span className="text-[11px] font-bold text-[#007AFF] shrink-0 flex items-center gap-0.5">
                <span>{showMobileCustomerDetails ? 'بستن' : 'تغییر'}</span>
                {showMobileCustomerDetails ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              </span>
            </button>

            <div className={`${showMobileCustomerDetails ? 'block' : 'hidden'} lg:block space-y-2.5`}>
            {/* Table Selection Dropdown */}
            <div className="flex items-center gap-1.5 bg-black/[0.03] p-1.5 rounded-xl border border-black/[0.04]">
              <UtensilsCrossed size={14} className="text-[#007AFF] shrink-0 mr-0.5" />
              <select
                value={activeTab.tableNumber ? String(activeTab.tableNumber) : ''}
                onChange={(e) => {
                  const val = e.target.value;
                  if (!val) {
                    updateActiveTab({ tableNumber: undefined, tableTitle: undefined });
                  } else {
                    const tbl = tables?.find(t => t.number === parseInt(val, 10));
                    updateActiveTab({
                      tableNumber: tbl?.number,
                      tableTitle: tbl?.title || `میز ${val}`,
                      title: tbl?.title || `میز ${val}`
                    });
                  }
                }}
                className="w-full bg-transparent text-xs font-semibold text-neutral-800 outline-none cursor-pointer"
              >
                <option value="">سفارش حضوری / بیرون‌بر (بدون میز)</option>
                {activeTab.tableNumber && !tables?.some(t => Number(t.number) === Number(activeTab.tableNumber)) && (
                  <option value={String(activeTab.tableNumber)}>
                    {activeTab.tableTitle || `میز ${activeTab.tableNumber}`}
                  </option>
                )}
                {tables?.map(t => (
                  <option key={t.id || t.number} value={String(t.number)}>
                    {t.title} ({t.section || 'سالن'}) {t.status === 'occupied' ? '• مشغول' : ''}
                  </option>
                ))}
              </select>
            </div>
            
            {/* Customer Club Picker & Optional Buyer Info */}
            <div ref={customerPickerBoxRef} className="space-y-1.5">
              <div className="flex items-center justify-between gap-1 px-0.5">
                <span className="text-[10px] font-bold text-neutral-600 flex items-center gap-1">
                  <UserCheck size={12} className="text-[#007AFF]" />
                  <span>خریدار و باشگاه مشتریان</span>
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setShowCustomerDropdown(prev => !prev)}
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold transition-all cursor-pointer flex items-center gap-1 border ${
                      showCustomerDropdown
                        ? 'bg-[#007AFF] text-white border-[#007AFF]'
                        : 'bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100'
                    }`}
                  >
                    <Users size={10} />
                    <span>باشگاه ({customers.length})</span>
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (settings?.id) {
                        const nextVal = !settings.requireCustomerPhone;
                        await db.settings.update(settings.id, { requireCustomerPhone: nextVal });
                        triggerServerDbSync(100);
                      }
                    }}
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold transition-all cursor-pointer flex items-center gap-1 border ${
                      settings?.requireCustomerPhone
                        ? 'bg-[#FF3B30]/10 text-[#FF3B30] border-[#FF3B30]/30'
                        : 'bg-neutral-100 text-neutral-500 border-black/[0.06] hover:bg-neutral-200'
                    }`}
                    title="اجباری یا اختیاری کردن دریافت شماره موبایل هنگام ثبت فاکتور"
                  >
                    <span className={`w-1.5 h-1.5 rounded-full ${settings?.requireCustomerPhone ? 'bg-[#FF3B30]' : 'bg-neutral-400'}`} />
                    <span>{settings?.requireCustomerPhone ? 'موبایل: اجباری' : 'موبایل: اختیاری'}</span>
                  </button>
                </div>
              </div>

              <div className="relative">
                <Search size={13} className="absolute right-2.5 top-2.5 text-neutral-400 pointer-events-none" />
                <input
                  ref={customerPhoneRef}
                  type="text"
                  placeholder="جستجو در باشگاه (نام، کد اشتراک یا موبایل)... [F3]"
                  value={clubSearchQuery}
                  onChange={(e) => {
                    setClubSearchQuery(e.target.value);
                    setShowCustomerDropdown(true);
                  }}
                  onFocus={() => setShowCustomerDropdown(true)}
                  onKeyDown={async (e) => {
                    if (e.key === 'Enter' && clubSearchQuery.trim()) {
                      e.preventDefault();
                      if (matchingCustomers.length === 1) {
                        const picked = matchingCustomers[0];
                        const cDefDisc = getCustomerDefaultDiscount(picked);
                        updateActiveTab({
                          customerId: picked.id,
                          customerPhone: picked.phone,
                          customerName: picked.name,
                          customerSubscriptionCode: picked.subscriptionCode,
                          customerAddress: picked.address,
                          ...(cDefDisc
                            ? {
                                discountType: cDefDisc.discountType,
                                discountValue: cDefDisc.discountValue,
                                appliedCustomerDiscountKey: String(picked.id)
                              }
                            : {})
                        });
                        setClubSearchQuery('');
                        setShowCustomerDropdown(false);
                      } else {
                        const rawQ = clubSearchQuery.trim();
                        const normDigits = normalizePhoneDigits(rawQ);
                        if (/^[0-9۰-۹٠-٩+\s-]+$/.test(rawQ) && normDigits.length >= 7) {
                          updateActiveTab({ customerId: undefined, customerPhone: normDigits });
                        } else {
                          updateActiveTab({ customerId: undefined, customerName: rawQ });
                        }
                        setClubSearchQuery('');
                        setShowCustomerDropdown(false);
                      }
                    }
                  }}
                  className="w-full pr-8 pl-7 py-2 bg-black/[0.03] border border-black/[0.06] focus:border-[#007AFF] focus:bg-white rounded-xl outline-none focus:ring-2 focus:ring-[#007AFF]/20 transition-all text-right text-xs"
                />
                {clubSearchQuery && (
                  <button
                    type="button"
                    onClick={() => setClubSearchQuery('')}
                    className="absolute left-2 top-2 text-neutral-400 hover:text-neutral-600 cursor-pointer"
                  >
                    <X size={14} />
                  </button>
                )}

                {/* Customer Club Searchable Dropdown */}
                {showCustomerDropdown && (
                  <div className="absolute right-0 left-0 mt-1 bg-white border border-black/[0.1] rounded-2xl shadow-xl z-50 max-h-56 overflow-y-auto divide-y divide-black/[0.04]">
                    {matchingCustomers.map(customer => {
                      const cDefDisc = getCustomerDefaultDiscount(customer);
                      return (
                        <button
                          key={customer.id}
                          type="button"
                          onClick={() => {
                            updateActiveTab({
                              customerId: customer.id,
                              customerPhone: customer.phone,
                              customerName: customer.name,
                              customerSubscriptionCode: customer.subscriptionCode,
                              customerAddress: customer.address,
                              ...(cDefDisc
                                ? {
                                    discountType: cDefDisc.discountType,
                                    discountValue: cDefDisc.discountValue,
                                    appliedCustomerDiscountKey: String(customer.id)
                                  }
                                : activeTab.appliedCustomerDiscountKey
                                ? {
                                    discountType: 'none',
                                    discountValue: 0,
                                    appliedCustomerDiscountKey: undefined
                                  }
                                : {})
                            });
                            setClubSearchQuery('');
                            setShowCustomerDropdown(false);
                          }}
                          className="w-full text-right px-3.5 py-2.5 hover:bg-blue-50/70 transition-colors flex flex-col gap-0.5 cursor-pointer"
                        >
                          <div className="flex justify-between items-center w-full gap-1">
                            <span className="font-bold text-neutral-800 text-xs">{customer.name || 'مشتری بدون نام'}</span>
                            <div className="flex items-center gap-1 flex-wrap justify-end">
                              {cDefDisc && (
                                <span className="bg-indigo-100 text-indigo-800 text-[9px] px-1.5 py-0.5 rounded-full font-bold font-mono">
                                  تخفیف: {cDefDisc.discountType === 'percent' ? `${cDefDisc.discountValue}%` : formatPosCurrency(cDefDisc.discountValue)}
                                </span>
                              )}
                              {(customer.walletBalance || 0) > 0 && (
                                <span className="bg-purple-100 text-purple-800 text-[9px] px-1.5 py-0.5 rounded-full font-bold font-mono">
                                  کیف پول: {formatCurrency(customer.walletBalance || 0)}
                                </span>
                              )}
                              {customer.subscriptionCode && (
                                <span className="bg-amber-100 text-amber-800 text-[9px] px-1.5 py-0.5 rounded-full font-bold font-mono">
                                  کد: {customer.subscriptionCode}
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="text-[10px] text-neutral-400 font-mono flex justify-between">
                            <span dir="ltr">{customer.phone || 'بدون شماره'}</span>
                            {customer.address && <span className="truncate max-w-[140px] text-neutral-500">{customer.address}</span>}
                          </div>
                        </button>
                      );
                    })}
                    {matchingCustomers.length === 0 && (
                      <div className="p-3 text-center space-y-1.5">
                        <div className="text-[11px] text-neutral-400">
                          {clubSearchQuery.trim()
                            ? `عضوی با عبارت «${clubSearchQuery.trim()}» در باشگاه یافت نشد.`
                            : 'هنوز عضوی در باشگاه مشتریان ثبت نشده است.'}
                        </div>
                        {clubSearchQuery.trim() && (
                          <button
                            type="button"
                            onClick={() => {
                              const rawQ = clubSearchQuery.trim();
                              const normDigits = normalizePhoneDigits(rawQ);
                              if (/^[0-9۰-۹٠-٩+\s-]+$/.test(rawQ) && normDigits.length >= 6) {
                                updateActiveTab({ customerId: undefined, customerPhone: normDigits });
                              } else {
                                updateActiveTab({ customerId: undefined, customerName: rawQ });
                              }
                              setClubSearchQuery('');
                              setShowCustomerDropdown(false);
                            }}
                            className="px-3 py-1 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 text-[11px] font-bold cursor-pointer"
                          >
                            ثبت «{clubSearchQuery.trim()}» به‌عنوان خریدار موقت فاکتور
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Compact Always-Available Optional Name & Mobile Inputs */}
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="text"
                  placeholder="نام خریدار (اختیاری)"
                  value={activeTab.customerName || ''}
                  onChange={(e) => {
                    const nextName = e.target.value;
                    updateActiveTab({ customerName: nextName });
                  }}
                  className="w-full px-2.5 py-1.5 bg-black/[0.025] border border-black/[0.06] rounded-xl outline-none focus:bg-white focus:border-[#007AFF] text-xs text-right"
                />
                <input
                  type="tel"
                  placeholder={`موبایل (${settings?.requireCustomerPhone ? 'اجباری' : 'اختیاری'})`}
                  value={activeTab.customerPhone}
                  onChange={async (e) => {
                    const val = e.target.value;
                    const normVal = normalizePhoneDigits(val);
                    const existing = customers.find(
                      c =>
                        (val.trim() && c.phone === val.trim()) ||
                        (normVal.length >= 10 && normalizePhoneDigits(c.phone) === normVal) ||
                        (c.subscriptionCode && val.trim() && c.subscriptionCode === val.trim())
                    );
                    if (existing) {
                      const defDisc = getCustomerDefaultDiscount(existing);
                      updateActiveTab({
                        customerId: existing.id,
                        customerPhone: existing.phone,
                        customerName: existing.name,
                        customerSubscriptionCode: existing.subscriptionCode,
                        customerAddress: existing.address,
                        ...(defDisc
                          ? {
                              discountType: defDisc.discountType,
                              discountValue: defDisc.discountValue,
                              appliedCustomerDiscountKey: String(existing.id)
                            }
                          : {})
                      });
                    } else {
                      updateActiveTab({
                        customerId: undefined,
                        customerPhone: val,
                        ...(activeTab.appliedCustomerDiscountKey
                          ? {
                              discountType: 'none',
                              discountValue: 0,
                              appliedCustomerDiscountKey: undefined
                            }
                          : {})
                      });
                    }
                  }}
                  className={`w-full px-2.5 py-1.5 bg-black/[0.025] border ${settings?.requireCustomerPhone && !activeTab.customerPhone ? 'border-[#FF3B30]/60 focus:border-[#FF3B30]' : 'border-black/[0.06] focus:border-[#007AFF]'} rounded-xl outline-none focus:bg-white text-xs text-left font-mono`}
                  dir="ltr"
                />
              </div>
            </div>

            {/* Active Customer / Club Status Pill & Delivery Address */}
            {(activeTabMatchedCustomer || activeTab.customerPhone.trim() || (activeTab.customerName || '').trim()) && (
              <div className="p-2 bg-neutral-50/90 rounded-2xl border border-black/[0.05] space-y-1.5 text-right">
                <div className="flex justify-between items-center gap-1 flex-wrap">
                  <div className="flex items-center gap-1 flex-wrap">
                    {activeTabMatchedCustomer ? (
                      <span className="text-[9px] bg-[#34C759]/15 text-[#1f8b3d] px-2 py-0.5 rounded-full font-bold">
                        عضو باشگاه {activeTabMatchedCustomer.subscriptionCode ? `(${activeTabMatchedCustomer.subscriptionCode})` : ''}
                      </span>
                    ) : (
                      <span className="text-[9px] bg-blue-50 text-blue-600 px-2 py-0.5 rounded-full font-bold">
                        {activeTab.customerPhone.trim() ? 'عضو جدید (ثبت خودکار)' : 'خریدار موقت فاکتور'}
                      </span>
                    )}
                    {activeTabMatchedCustomer && (activeTabMatchedCustomer.walletBalance || 0) > 0 && (
                      <span className="text-[9px] bg-purple-100 text-purple-700 px-2 py-0.5 rounded-full font-bold font-mono flex items-center gap-1">
                        <Wallet size={10} />
                        <span>{formatCurrency(activeTabMatchedCustomer.walletBalance || 0)}</span>
                      </span>
                    )}
                    {activeTabMatchedCustomer?.isClubApproved && (
                      <span className="text-[9px] bg-emerald-100 text-emerald-800 px-1.5 py-0.5 rounded-full font-bold flex items-center gap-0.5">
                        <ShieldCheck size={10} />
                        <span>تاییدشده</span>
                      </span>
                    )}
                    {(() => {
                      const matchedDefDisc = getCustomerDefaultDiscount(activeTabMatchedCustomer);
                      if (!matchedDefDisc) return null;
                      return (
                        <span className="text-[9px] bg-indigo-100 text-indigo-800 px-1.5 py-0.5 rounded-full font-bold flex items-center gap-0.5 font-mono">
                          <Percent size={9} />
                          <span>
                            تخفیف: {matchedDefDisc.discountType === 'percent' ? `${matchedDefDisc.discountValue}%` : formatPosCurrency(matchedDefDisc.discountValue)}
                          </span>
                        </span>
                      );
                    })()}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      updateActiveTab({
                        customerId: undefined,
                        customerPhone: '',
                        customerName: '',
                        customerSubscriptionCode: '',
                        customerAddress: '',
                        ...(activeTab.appliedCustomerDiscountKey
                          ? {
                              discountType: 'none',
                              discountValue: 0,
                              appliedCustomerDiscountKey: undefined
                            }
                          : {})
                      });
                      setClubSearchQuery('');
                    }}
                    className="text-[10px] text-rose-600 hover:bg-rose-50 px-1.5 py-0.5 rounded-lg font-bold cursor-pointer"
                  >
                    پاک کردن
                  </button>
                </div>
                <input
                  type="text"
                  placeholder="آدرس بیرون‌بر (اختیاری)"
                  value={activeTab.customerAddress || ''}
                  onChange={(e) => updateActiveTab({ customerAddress: e.target.value })}
                  className="w-full px-2.5 py-1 bg-white border border-black/[0.06] rounded-xl outline-none focus:border-[#007AFF] text-[11px] text-right"
                />
              </div>
            )}
            </div>
          </div>

          {/* Cart Items */}
          <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2 scrollbar-none">
            {activeTab.items.map(item => (
              <div key={item.menuItemId} className="bg-neutral-50/70 border border-black/[0.04] p-2.5 rounded-2xl">
                <div className="flex justify-between items-start gap-1.5 mb-1.5">
                  <span className="font-semibold text-neutral-900 text-xs break-words whitespace-normal leading-tight flex-1">{item.name}</span>
                  {can('pos_delete_item') && (
                    <button 
                      onClick={() => handleRemoveItem(item.menuItemId)}
                      className="text-neutral-400 hover:text-[#FF3B30] p-0.5 shrink-0 cursor-pointer active:scale-90 transition-all"
                      title="حذف از سفارش"
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>
                <div className="flex justify-between items-center">
                  <div className="flex items-center gap-1.5">
                    {editingPriceId === item.menuItemId ? (
                      <div className="flex items-center gap-1">
                        <input
                          type="number"
                          value={tempPrice}
                          onChange={(e) => setTempPrice(e.target.value)}
                          className="w-20 px-2 py-0.5 text-xs border border-black/[0.1] rounded-lg outline-none bg-white"
                          autoFocus
                          dir="ltr"
                          onKeyDown={(e) => e.key === 'Enter' && handleSavePrice(item.menuItemId)}
                        />
                        <button 
                          onClick={() => handleSavePrice(item.menuItemId)}
                          className="p-1 bg-[#007AFF]/10 text-[#007AFF] rounded-lg hover:bg-[#007AFF]/20 cursor-pointer"
                        >
                          <Check size={12} />
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1 group">
                        <span className="text-[#007AFF] font-bold text-xs font-mono">{formatPosCurrency(item.price)}</span>
                        <button 
                          onClick={() => handleStartPriceEdit(item)}
                          className="p-0.5 text-neutral-300 opacity-0 group-hover:opacity-100 transition-opacity hover:text-[#007AFF] rounded cursor-pointer"
                        >
                          <Edit3 size={11} />
                        </button>
                      </div>
                    )}
                  </div>
                  
                  <div className="flex items-center gap-2 bg-white rounded-xl border border-black/[0.06] p-0.5 shadow-2xs">
                    <button 
                      onClick={() => handleAdjustQuantity(item.menuItemId, -1)}
                      className="w-6 h-6 flex items-center justify-center rounded-lg bg-black/[0.04] hover:bg-black/[0.08] active:scale-90 text-neutral-700 transition-all cursor-pointer"
                    >
                      <Minus size={11} />
                    </button>
                    <span className="font-semibold text-xs w-4 text-center font-mono">{item.quantity}</span>
                    <button 
                      onClick={() => handleAdjustQuantity(item.menuItemId, 1)}
                      className="w-6 h-6 flex items-center justify-center rounded-lg bg-neutral-900 hover:bg-black active:scale-90 text-white transition-all cursor-pointer"
                    >
                      <Plus size={11} />
                    </button>
                  </div>
                </div>
                <div className="mt-1.5 text-left text-[11px] font-semibold text-neutral-500 border-t border-black/[0.03] pt-1 font-mono">
                  جمع: {formatPosCurrency(item.price * item.quantity)}
                </div>
              </div>
            ))}
            
            {activeTab.items.length === 0 && (
              <div className="flex flex-col items-center justify-center h-full text-neutral-400 opacity-60 py-10">
                <ReceiptIcon size={40} className="mb-2 stroke-1" />
                <p className="text-xs font-medium">سبد خرید خالی است.</p>
              </div>
            )}
          </div>

          {/* Settings / Discount & Tax Compact Toolbar */}
          <div className="px-3 py-2 bg-neutral-50/70 border-t border-black/[0.04] shrink-0 space-y-1.5">
            <div className="flex items-center justify-between gap-1.5">
              {/* Tax button toggle */}
              <button
                type="button"
                onClick={() => updateActiveTab({ taxEnabled: !activeTab.taxEnabled })}
                className={`px-2.5 py-1 rounded-xl text-xs font-medium flex items-center gap-1.5 transition-all border shrink-0 active:scale-95 cursor-pointer ${
                  activeTab.taxEnabled 
                    ? 'bg-[#007AFF]/10 border-[#007AFF]/30 text-[#007AFF] shadow-2xs' 
                    : 'bg-white border-black/[0.06] text-neutral-500 hover:bg-neutral-100'
                }`}
              >
                <span className={`w-2 h-2 rounded-full ${activeTab.taxEnabled ? 'bg-[#007AFF]' : 'bg-neutral-300'}`} />
                <span>مالیات ({settings?.taxPercentage || 0}%)</span>
              </button>

              {/* Discount selector */}
              {can('pos_discount') ? (
                <div className="flex items-center gap-1 flex-1 justify-end">
                  <select 
                    value={activeTab.discountType}
                    onChange={(e) => updateActiveTab({ discountType: e.target.value as any, discountValue: 0 })}
                    className="px-2 py-1 text-xs bg-white border border-black/[0.06] rounded-xl outline-none focus:border-[#007AFF] font-medium text-neutral-700"
                  >
                    <option value="none">تخفیف: ندارد</option>
                    <option value="percent">درصدی (%)</option>
                    <option value="amount">مبلغی</option>
                  </select>
                  
                  {activeTab.discountType !== 'none' && (
                    <div className="relative w-20 shrink-0">
                      <input 
                        type="number"
                        value={activeTab.discountValue || ''}
                        onChange={(e) => updateActiveTab({ discountValue: Number(e.target.value) })}
                        className="w-full px-2 py-1 text-xs bg-white border border-black/[0.08] rounded-xl outline-none focus:border-[#007AFF] text-left font-mono font-bold"
                        dir="ltr"
                        placeholder={activeTab.discountType === 'percent' ? '%' : 'مبلغ'}
                        autoFocus
                      />
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-[11px] text-neutral-400 font-medium">بدون مجوز تخفیف</div>
              )}
            </div>
          </div>

          {/* Checkout Block */}
          <div className="p-3.5 bg-white border-t border-black/[0.06] shrink-0 shadow-[0_-4px_16px_rgba(0,0,0,0.02)] z-10 space-y-2.5">
            <div className="space-y-1 text-xs text-neutral-600">
              <div className="flex justify-between items-center">
                <span>جمع اقلام:</span>
                <span className="font-semibold text-neutral-900 font-mono">{formatPosCurrency(activeTabSubtotal)}</span>
              </div>
              {discountAmount > 0 && (
                <div className="flex justify-between items-center text-[#34C759] font-medium">
                  <span>تخفیف:</span>
                  <span className="font-mono">-{formatPosCurrency(discountAmount)}</span>
                </div>
              )}
              {taxAmount > 0 && (
                <div className="flex justify-between items-center text-[#FF3B30] font-medium">
                  <span>مالیات ({settings?.taxPercentage || 0}%):</span>
                  <span className="font-mono">+{formatPosCurrency(taxAmount)}</span>
                </div>
              )}
              <div className="flex justify-between items-center pt-2 border-t border-black/[0.04]">
                <span className="text-neutral-900 font-semibold text-sm">مبلغ نهایی:</span>
                <span className="text-xl font-bold text-[#007AFF] font-mono">{formatPosCurrency(activeTabTotal)}</span>
              </div>
            </div>
            
            {/* Automatic Kitchen/Bar Slip Toggle (Price-Free Internal Ticket) */}
            <button
              type="button"
              onClick={toggleAutoPrintKitchen}
              className={`w-full px-3 py-2 rounded-xl border text-xs font-semibold flex items-center justify-between transition-all cursor-pointer ${
                autoPrintKitchen
                  ? 'bg-amber-50 border-amber-300/80 text-amber-900'
                  : 'bg-neutral-50 border-black/[0.06] text-neutral-500 hover:bg-neutral-100'
              }`}
              title="پس از چاپ فیش مشتری، رسید دوم بدون مبلغ مخصوص آشپزخانه/بار چاپ شود"
            >
              <span className="flex items-center gap-1.5">
                <ChefHat size={14} className={autoPrintKitchen ? 'text-amber-600' : 'text-neutral-400'} />
                <span>چاپ رسید آشپزخانه (بدون مبلغ)</span>
              </span>
              <span
                className={`px-2 py-0.5 rounded-lg text-[10px] font-bold ${
                  autoPrintKitchen ? 'bg-amber-600 text-white' : 'bg-neutral-200 text-neutral-600'
                }`}
              >
                {autoPrintKitchen ? 'فعال' : 'غیرفعال'}
              </span>
            </button>

            {activeTabInvoicedInfo.alreadyInvoiced ? (
              <div className="bg-emerald-50 border border-emerald-300 rounded-2xl p-3 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2 text-emerald-900 font-black">
                  <span className="flex items-center gap-1.5">
                    <Lock size={14} className="text-emerald-600 shrink-0" />
                    <span>
                      {activeTabInvoicedInfo.invoiceNumber
                        ? `قبلاً فاکتور شده (#${activeTabInvoicedInfo.invoiceNumber})`
                        : 'این سفارش قبلاً فاکتور شده است'}
                    </span>
                  </span>
                </div>
                <p className="text-[11px] text-emerald-800 leading-relaxed">
                  برای جلوگیری از ثبت تکراری، امکان صدور فاکتور مجدد برای این سفارش مسدود شده است.
                </p>
                <div className="flex items-center gap-1.5">
                  {activeTabInvoicedInfo.networkOrder && (
                    <button
                      type="button"
                      onClick={() => activeTabInvoicedInfo.networkOrder && setReviewingNetworkOrder(activeTabInvoicedInfo.networkOrder)}
                      className="flex-1 py-2 px-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px] cursor-pointer transition-all"
                    >
                      جزئیات فاکتور و مشتری
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={(e) => handleCloseTab(activeTab.id, e)}
                    className="py-2 px-3 rounded-xl bg-white border border-emerald-300 hover:bg-emerald-100 text-emerald-900 font-bold text-[11px] cursor-pointer transition-all"
                  >
                    بستن تب
                  </button>
                </div>
              </div>
            ) : can('pos_checkout') ? (
              <button 
                type="button"
                data-kbd-submit="true"
                onClick={handleCheckout}
                disabled={activeTab.items.length === 0}
                className="w-full bg-[#007AFF] hover:bg-[#0062cc] active:scale-[0.98] disabled:bg-neutral-200 disabled:text-neutral-400 disabled:cursor-not-allowed text-white py-3.5 rounded-2xl font-semibold text-sm flex items-center justify-center gap-2 transition-all shadow-[0_4px_16px_rgba(0,122,255,0.3)] disabled:shadow-none cursor-pointer"
                title="ثبت و تسویه فاکتور (F9 یا Ctrl+Enter)"
              >
                <CreditCard size={18} />
                <span>{autoPrintKitchen ? 'ثبت فاکتور + فیش مشتری و آشپزخانه (F9)' : 'ثبت فاکتور و چاپ (F9)'}</span>
              </button>
            ) : (
              <button 
                disabled
                className="w-full bg-neutral-100 text-neutral-400 py-3 rounded-2xl font-medium text-xs flex items-center justify-center gap-2 cursor-not-allowed border border-black/[0.06]"
                title="شما مجوز ثبت نهایی فاکتور فروش ندارید."
              >
                <Lock size={15} />
                <span>عدم دسترسی به ثبت نهایی فاکتور فروش</span>
              </button>
            )}
          </div>
          
        </div>

      </div>

      {/* Category Management Modal */}
      {isCategoryModalOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 backdrop-blur-2xs p-3 sm:p-4 animate-in fade-in" dir="rtl">
          <div className="bg-white rounded-3xl max-w-lg w-full max-h-[88dvh] sm:max-h-[90dvh] flex flex-col p-5 sm:p-6 shadow-2xl border border-slate-200 overflow-hidden space-y-4 animate-in zoom-in-95">
            <div className="flex justify-between items-center pb-3 border-b border-slate-100 shrink-0">
              <h3 className="font-bold text-base text-slate-800 flex items-center gap-2">
                <Layers size={18} className="text-[#007AFF]" />
                <span>{editingCategory ? 'ویرایش نام دسته‌بندی' : 'مدیریت و تعریف دسته‌بندی‌های منو'}</span>
              </h3>
              <button 
                type="button"
                onClick={() => {
                  setIsCategoryModalOpen(false);
                  setEditingCategory(null);
                  setCategoryNameInput('');
                }}
                className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-500 cursor-pointer transition-colors"
              >
                <X size={16} />
              </button>
            </div>

            {/* Input Form */}
            <div className="space-y-2">
              <label className="text-xs font-semibold text-slate-700 block">
                {editingCategory ? 'ویرایش عنوان دسته‌بندی انتخاب‌شده:' : 'عنوان دسته‌بندی جدید:'}
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  placeholder="مثال: نوشیدنی‌های گرم، پیتزا، پیش‌غذا..."
                  value={categoryNameInput}
                  onChange={(e) => setCategoryNameInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleSaveCategory();
                    }
                  }}
                  className="flex-1 px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 focus:bg-white focus:border-[#007AFF] outline-none transition-all font-medium"
                  autoFocus
                />
                <button
                  type="button"
                  onClick={handleSaveCategory}
                  disabled={!categoryNameInput.trim()}
                  className="px-5 py-2.5 bg-[#007AFF] hover:bg-[#0062cc] active:scale-95 disabled:opacity-40 text-white rounded-xl text-xs font-bold transition-all shadow-xs flex items-center gap-1.5 cursor-pointer shrink-0"
                >
                  <Check size={14} />
                  <span>{editingCategory ? 'ثبت تغییر' : 'افزودن دسته'}</span>
                </button>
                {editingCategory && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingCategory(null);
                      setCategoryNameInput('');
                    }}
                    className="px-3 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-xl text-xs font-medium cursor-pointer"
                  >
                    انصراف
                  </button>
                )}
              </div>
            </div>

            {/* List of existing categories */}
            <div className="space-y-1.5 pt-2 border-t border-slate-100">
              <span className="text-xs font-bold text-slate-600 block mb-1">
                دسته‌بندی‌های فعلی ({sortedCategories.length} گروه):
              </span>
              <div className="max-h-60 overflow-y-auto space-y-1.5 pr-1 scrollbar-thin">
                {sortedCategories.map((cat, idx) => {
                  const itemCount = allMenuItems?.filter(i => i.categoryId === cat.id).length || 0;
                  const isBeingEdited = editingCategory?.id === cat.id;
                  return (
                    <div 
                      key={cat.id}
                      className={`flex items-center justify-between p-3 rounded-2xl border transition-all ${
                        isBeingEdited 
                          ? 'bg-blue-50/70 border-[#007AFF] shadow-xs' 
                          : 'bg-slate-50/70 hover:bg-slate-100/70 border-slate-200/80'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] font-mono font-bold text-slate-400 bg-white px-2 py-0.5 rounded-lg border border-slate-200">
                          #{idx + 1}
                        </span>
                        <span className="text-xs font-bold text-slate-800">{cat.name}</span>
                        <span className="text-[11px] text-slate-400 font-normal">
                          ({itemCount} کالا)
                        </span>
                      </div>

                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={(e) => handleMoveCategoryStep(cat, -1, e)}
                          disabled={idx === 0}
                          className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-white disabled:opacity-20 rounded-lg transition-colors cursor-pointer"
                          title="انتقال دسته‌بندی به بالاتر"
                        >
                          <ArrowUp size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => handleMoveCategoryStep(cat, 1, e)}
                          disabled={idx === sortedCategories.length - 1}
                          className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-white disabled:opacity-20 rounded-lg transition-colors cursor-pointer"
                          title="انتقال دسته‌بندی به پایین‌تر"
                        >
                          <ArrowDown size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingCategory(cat);
                            setCategoryNameInput(cat.name);
                          }}
                          className="p-1.5 text-slate-500 hover:text-[#007AFF] hover:bg-white rounded-lg transition-colors cursor-pointer"
                          title="ویرایش نام دسته‌بندی"
                        >
                          <Edit2 size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteCategory(cat)}
                          className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                          title="حذف دسته‌بندی"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  );
                })}
                {sortedCategories.length === 0 && (
                  <p className="text-center text-xs text-slate-400 py-6">هنوز هیچ دسته‌بندی تعریف نشده است.</p>
                )}
              </div>
            </div>

            <div className="pt-2 flex justify-end">
              <button
                type="button"
                onClick={() => {
                  setIsCategoryModalOpen(false);
                  setEditingCategory(null);
                  setCategoryNameInput('');
                }}
                className="px-5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition-all cursor-pointer"
              >
                بستن
              </button>
            </div>
          </div>
        </div>
      )}

      {/* POS Payment & Bank/Cashbox/Cheque/Wallet/Credit Selector Modal */}
      <POSPaymentModal
        isOpen={isPaymentModalOpen}
        onClose={() => setIsPaymentModalOpen(false)}
        totalAmount={activeTabTotal}
        initialPaymentMethod={activeTab.preferredPaymentMethod}
        customerId={activeTab.customerId}
        customerPhone={activeTab.customerPhone}
        customerName={activeTab.customerName}
        customerSubscriptionCode={activeTab.customerSubscriptionCode}
        customerAddress={activeTab.customerAddress}
        requireCustomerPhone={Boolean(settings?.requireCustomerPhone)}
        onConfirm={handleConfirmPayment}
      />

      {/* Today's Sales List & Daily Register Closing Drawer (Direct inside POS) */}
      <POSDailySalesDrawer
        isOpen={isDailySalesOpen}
        onClose={() => setIsDailySalesOpen(false)}
        todayOrders={todayOrders}
        canEdit={can('pos_checkout')}
        canCloseRegister={can('pos_checkout') || can('pos_view_daily_sales')}
        initialTab={dailySalesInitialTab}
        onPrintOrder={(order, mode) => handleTriggerPrint(order, mode)}
        onEditOrder={(order) => setEditingOrder(order)}
      />

      {/* Edit Order Modal (launched from Daily Sales Drawer) */}
      <EditOrderModal
        order={editingOrder}
        isOpen={!!editingOrder}
        onClose={() => setEditingOrder(null)}
        onOrderUpdated={() => {
          setEditingOrder(null);
          triggerServerDbSync(100);
        }}
      />

      {/* Incoming Network Order Review & Confirmation Modal */}
      {reviewingNetworkOrder && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center p-3 sm:p-5 bg-slate-900/60 backdrop-blur-xs" dir="rtl">
          <div className="bg-white rounded-3xl max-w-lg w-full max-h-[88dvh] flex flex-col shadow-2xl border border-slate-100 overflow-hidden animate-in zoom-in-95 duration-200">
            <div className="bg-gradient-to-r from-amber-500 to-orange-500 text-white p-4 sm:p-5 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-white/20 flex items-center justify-center shrink-0">
                  <BellRing size={20} />
                </div>
                <div>
                  <h3 className="text-sm sm:text-base font-black">
                    {reviewingNetworkOrder.tableTitle || `میز ${reviewingNetworkOrder.tableNumber}`}
                  </h3>
                  <p className="text-[11px] text-amber-50 flex items-center gap-1.5 mt-0.5">
                    <span>
                      {reviewingNetworkOrder.source === 'waiter_tablet'
                        ? `سفارش تبلت گارسون${reviewingNetworkOrder.waiterName ? ` (${reviewingNetworkOrder.waiterName})` : ''}`
                        : reviewingNetworkOrder.source === 'customer_wallet'
                        ? 'سفارش از باشگاه مشتریان / منو'
                        : 'سفارش مستقیم مشتری از منوی QR'}
                    </span>
                    <span>•</span>
                    <span className="font-mono">{reviewingNetworkOrder.tempId}</span>
                  </p>
                </div>
              </div>

              <button
                type="button"
                data-kbd-close="true"
                onClick={() => setReviewingNetworkOrder(null)}
                className="w-8 h-8 rounded-full bg-white/20 hover:bg-white/30 flex items-center justify-center text-white cursor-pointer"
                aria-label="بستن"
              >
                <X size={16} />
              </button>
            </div>

            {/* Body */}
            {(() => {
              const latestNet =
                allNetworkOrders.find(
                  (n) =>
                    (reviewingNetworkOrder.tempId && n.tempId === reviewingNetworkOrder.tempId) ||
                    (reviewingNetworkOrder.id && n.id === reviewingNetworkOrder.id)
                ) || reviewingNetworkOrder;
              const finalOrder = findFinalizedOrderForNetwork(latestNet, allOrders);
              const alreadyInvoiced = isNetworkOrderInvoiced(latestNet, finalOrder);
              const finalInvoiceNum = getFinalInvoiceNumber(latestNet, finalOrder);
              const customerInfo = resolveCustomerDetailsForOrder(latestNet, finalOrder, customers);
              const displayItems = finalOrder?.items && finalOrder.items.length > 0 ? finalOrder.items : latestNet.items || [];
              const displaySubtotal = finalOrder?.subtotal ?? latestNet.subtotal ?? 0;
              const displayDiscount =
                finalOrder
                  ? finalOrder.discountType === 'percent'
                    ? Math.round((displaySubtotal * (finalOrder.discountValue || 0)) / 100)
                    : finalOrder.discountType === 'amount'
                    ? Number(finalOrder.discountValue || 0)
                    : 0
                  : Number(latestNet.discountAmount || 0);
              const displayTax = Number(finalOrder?.taxAmount ?? latestNet.taxAmount ?? 0);
              const displayTaxPct = Number(finalOrder?.taxPercentage ?? latestNet.taxPercentage ?? 0);
              const displayTotal = finalOrder?.total ?? latestNet.total ?? latestNet.subtotal ?? 0;

              return (
                <>
                  <div className="p-4 sm:p-5 overflow-y-auto space-y-4 flex-1">
                    {/* Status Banner */}
                    {!alreadyInvoiced && (
                      <div className={`p-3 rounded-2xl border text-xs font-bold flex items-center justify-between ${
                        latestNet.status === 'pending'
                          ? 'bg-amber-50 border-amber-200 text-amber-900'
                          : latestNet.status === 'accepted'
                          ? 'bg-blue-50 border-blue-200 text-blue-900'
                          : 'bg-rose-50 border-rose-200 text-rose-900'
                      }`}>
                        <span className="flex items-center gap-1.5">
                          {latestNet.status === 'pending' ? <Clock size={15} /> : latestNet.status === 'rejected' ? <XCircle size={15} /> : <CheckCircle2 size={15} />}
                          <span>
                            {latestNet.status === 'pending'
                              ? 'در انتظار تایید در صندوق'
                              : latestNet.status === 'accepted'
                              ? 'تایید و به تب صندوق منتقل شده است'
                              : 'این سفارش رد شده است'}
                          </span>
                        </span>
                        {latestNet.createdAt && (
                          <span className="font-mono text-[11px] opacity-80">
                            {new Date(latestNet.createdAt).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' })}
                          </span>
                        )}
                      </div>
                    )}

                    {/* Finalized Invoice Lock + Customer & Loyalty Club Summary */}
                    <CustomerClubSummaryCard
                      customerInfo={customerInfo}
                      networkOrder={latestNet}
                      finalOrder={finalOrder}
                      alreadyInvoiced={alreadyInvoiced}
                      invoiceNumber={finalInvoiceNum}
                    />

                    {/* Items List */}
                    <div className="border border-slate-200 rounded-2xl overflow-hidden">
                      <div className="bg-slate-100 px-3.5 py-2 grid grid-cols-12 text-[11px] font-bold text-slate-600">
                        <span className="col-span-6">نام آیتم</span>
                        <span className="col-span-2 text-center">تعداد</span>
                        <span className="col-span-4 text-left">جمع</span>
                      </div>
                      <div className="divide-y divide-slate-100">
                        {displayItems.map((item: any, idx: number) => (
                          <div key={idx} className="px-3.5 py-2.5 grid grid-cols-12 items-center text-xs">
                            <div className="col-span-6">
                              <div className="font-bold text-slate-800">{item.name}</div>
                              {(item.note || item.notes) && (
                                <div className="text-[10px] text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded mt-0.5 w-fit">
                                  یادداشت: {item.note || item.notes}
                                </div>
                              )}
                            </div>
                            <div className="col-span-2 text-center font-mono font-bold text-slate-900">
                              {item.quantity}
                            </div>
                            <div className="col-span-4 text-left font-mono font-bold text-blue-600">
                              {formatPosCurrency((item.price || 0) * (item.quantity || 1))}
                            </div>
                          </div>
                        ))}
                      </div>
                      <div className="bg-slate-50 px-3.5 py-2.5 border-t border-slate-200 space-y-1 text-xs">
                        {(displayDiscount > 0 || displayTax > 0) && (
                          <div className="flex items-center justify-between text-slate-600">
                            <span>جمع اقلام:</span>
                            <span className="font-mono font-semibold">{formatPosCurrency(displaySubtotal)}</span>
                          </div>
                        )}
                        {displayDiscount > 0 && (
                          <div className="flex items-center justify-between text-emerald-700 font-semibold">
                            <span>تخفیف اختصاصی:</span>
                            <span className="font-mono">-{formatPosCurrency(displayDiscount)}</span>
                          </div>
                        )}
                        {displayTax > 0 && (
                          <div className="flex items-center justify-between text-rose-700 font-semibold">
                            <span>مالیات ({displayTaxPct}%):</span>
                            <span className="font-mono">+{formatPosCurrency(displayTax)}</span>
                          </div>
                        )}
                        <div className="flex items-center justify-between font-black pt-1 border-t border-slate-200/80">
                          <span className="text-slate-700">
                            {alreadyInvoiced ? 'مبلغ نهایی فاکتور:' : 'مبلغ نهایی سفارش:'}
                          </span>
                          <span className="text-blue-700 font-mono text-sm">{formatPosCurrency(displayTotal)}</span>
                        </div>
                      </div>
                    </div>

                    {latestNet.notes && (
                      <div className="bg-amber-50/70 border border-amber-200 rounded-2xl p-3 text-xs text-amber-950">
                        <strong className="block mb-0.5">توضیحات سفارش:</strong>
                        <span>{latestNet.notes}</span>
                      </div>
                    )}
                  </div>

                  {/* Footer Actions */}
                  <div className="p-4 border-t border-slate-100 bg-slate-50 flex flex-wrap items-center justify-between gap-2 shrink-0">
                    {!alreadyInvoiced && latestNet.status === 'pending' ? (
                      <>
                        <button
                          type="button"
                          onClick={() => handleRejectNetworkOrder(latestNet)}
                          className="px-3.5 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold transition-all cursor-pointer"
                        >
                          رد سفارش
                        </button>
                        <div className="flex items-center gap-2 mr-auto">
                          <button
                            type="button"
                            onClick={() => handleAcceptNetworkOrder(latestNet, false)}
                            className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-sm transition-all cursor-pointer active:scale-95 flex items-center gap-1.5"
                          >
                            <CheckCircle2 size={15} />
                            <span>تایید و باز کردن در تب صندوق</span>
                          </button>
                          {can('pos_checkout') && (
                            <button
                              type="button"
                              data-kbd-submit="true"
                              onClick={() => handleAcceptNetworkOrder(latestNet, true)}
                              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm transition-all cursor-pointer active:scale-95 flex items-center gap-1.5"
                            >
                              <CreditCard size={15} />
                              <span>تایید و تسویه مستقیم</span>
                            </button>
                          )}
                        </div>
                      </>
                    ) : (
                      <div className="flex items-center justify-between w-full gap-2">
                        {finalOrder ? (
                          <button
                            type="button"
                            onClick={() => handleTriggerPrint(finalOrder, 'customer')}
                            className="px-4 py-2 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                          >
                            <ReceiptIcon size={14} />
                            <span>چاپ مجدد فیش #{finalOrder.invoiceNumber}</span>
                          </button>
                        ) : <span />}
                        <button
                          type="button"
                          onClick={() => setReviewingNetworkOrder(null)}
                          className="px-5 py-2 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-800 text-xs font-bold cursor-pointer"
                        >
                          بستن
                        </button>
                      </div>
                    )}
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}

      {/* Keyboard Shortcuts Floating Popover (Top-most layer above cart sidebar and all panels) */}
      {showKeyboardHelp && (
        <>
          <div
            className="fixed inset-0 z-[124] bg-slate-900/15 backdrop-blur-[1px]"
            onClick={() => setShowKeyboardHelp(false)}
          />
          <div
            dir="rtl"
            role="dialog"
            aria-label="راهنمای کلیدهای سریع صندوق"
            className="fixed top-24 sm:top-20 left-3 sm:left-5 z-[125] w-[calc(100vw-1.5rem)] max-w-sm bg-white border border-slate-200/90 rounded-2xl shadow-[0_20px_50px_rgba(15,23,42,0.22)] p-4 text-xs space-y-2 animate-in fade-in zoom-in-95 duration-150"
          >
            <div className="font-black text-slate-900 pb-2 border-b border-slate-100 flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5">
                <Keyboard size={15} className="text-[#007AFF]" />
                <span>کلیدهای سریع صندوق (بدون نیاز به موس)</span>
              </span>
              <button
                type="button"
                onClick={() => setShowKeyboardHelp(false)}
                className="w-6 h-6 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-500 hover:text-slate-800 flex items-center justify-center cursor-pointer transition-colors"
                title="بستن (Esc)"
              >
                <X size={13} />
              </button>
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 py-0.5">
                <span className="text-slate-600 font-medium">جستجوی سریع کالا:</span>
                <kbd dir="ltr" className="font-mono font-bold bg-slate-100 border border-slate-200 text-slate-800 px-2 py-0.5 rounded-lg text-[11px]">F2 / /</kbd>
              </div>
              <div className="flex items-center justify-between gap-2 py-0.5">
                <span className="text-slate-600 font-medium">انتخاب کالا و افزودن به سبد:</span>
                <kbd dir="ltr" className="font-mono font-bold bg-slate-100 border border-slate-200 text-slate-800 px-2 py-0.5 rounded-lg text-[11px]">↑ ↓ + Enter</kbd>
              </div>
              <div className="flex items-center justify-between gap-2 py-0.5">
                <span className="text-slate-600 font-medium">کم / زیاد کردن آخرین آیتم سبد:</span>
                <kbd dir="ltr" className="font-mono font-bold bg-slate-100 border border-slate-200 text-slate-800 px-2 py-0.5 rounded-lg text-[11px]">+ / -</kbd>
              </div>
              <div className="flex items-center justify-between gap-2 py-0.5">
                <span className="text-slate-600 font-medium">ورود موبایل و باشگاه مشتری:</span>
                <kbd dir="ltr" className="font-mono font-bold bg-slate-100 border border-slate-200 text-slate-800 px-2 py-0.5 rounded-lg text-[11px]">F3</kbd>
              </div>
              <div className="flex items-center justify-between gap-2 py-0.5">
                <span className="text-slate-600 font-medium">پرداخت و ثبت نهایی فاکتور:</span>
                <kbd dir="ltr" className="font-mono font-bold bg-blue-50 border border-blue-200 text-blue-800 px-2 py-0.5 rounded-lg text-[11px]">F9 / Ctrl+Enter</kbd>
              </div>
              <div className="flex items-center justify-between gap-2 py-0.5">
                <span className="text-slate-600 font-medium">لیست فروش‌های امروز:</span>
                <kbd dir="ltr" className="font-mono font-bold bg-slate-100 border border-slate-200 text-slate-800 px-2 py-0.5 rounded-lg text-[11px]">F4</kbd>
              </div>
              <div className="flex items-center justify-between gap-2 py-0.5">
                <span className="text-slate-600 font-medium">سفارش جدید / تعویض تب:</span>
                <kbd dir="ltr" className="font-mono font-bold bg-slate-100 border border-slate-200 text-slate-800 px-2 py-0.5 rounded-lg text-[11px]">F8 / Alt+←→</kbd>
              </div>
              <div className="flex items-center justify-between gap-2 py-0.5">
                <span className="text-slate-600 font-medium">باز/بستن راهنما یا پاک کردن جستجو:</span>
                <kbd dir="ltr" className="font-mono font-bold bg-slate-100 border border-slate-200 text-slate-800 px-2 py-0.5 rounded-lg text-[11px]">F1 / Esc</kbd>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
