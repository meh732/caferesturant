/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { 
  Store, UtensilsCrossed, BarChart3, Settings, Users, Calculator, 
  ShieldCheck, LogOut, UserCheck, ChevronDown, Menu as MenuIcon, X,
  QrCode, Tablet, Smartphone, MessageSquare, Bell, BellRing, Server, CheckCircle2,
  Calendar, Lock
} from 'lucide-react';
import POSScreen from './components/POS/POSScreen';
import MenuManagerScreen from './components/MenuManager/MenuManagerScreen';
import ReportsScreen from './components/Reports/ReportsScreen';
import SettingsScreen from './components/Settings/SettingsScreen';
import CustomersScreen from './components/Customers/CustomersScreen';
import AccountingScreen from './components/Accounting/AccountingScreen';
import UsersScreen from './components/Users/UsersScreen';
import TablesScreen from './components/Tables/TablesScreen';
import ChatScreen from './components/Chat/ChatScreen';
import NotificationsScreen from './components/Notifications/NotificationsScreen';
import CustomerMenuView from './components/CustomerMenu/CustomerMenuView';
import WaiterTabletScreen from './components/WaiterTablet/WaiterTabletScreen';
import LoginScreen from './components/Auth/LoginScreen';
import SwitchUserModal from './components/Auth/SwitchUserModal';
import MobileAppQrModal from './components/Common/MobileAppQrModal';
import PWAInstallBanner from './components/Common/PWAInstallBanner';
import TopPWAInstallBar from './components/Common/TopPWAInstallBar';
import PWAInstallButton from './components/Common/PWAInstallButton';
import { ServerLicenseModal } from './components/Common/ServerLicenseModal';
import { TauriModeModal } from './components/Common/TauriModeModal';
import { AuthProvider, useAuth, TabType, ROLE_LABELS } from './context/AuthContext';
import { FiscalYearProvider, useFiscalYear } from './context/FiscalYearContext';
import { db, NetworkOrder, ensureDefaultInventoryData, ensureDefaultTables, ensureDefaultBankingData, ensureDefaultChartOfAccounts, ensureDefaultRawMaterialCategories, cleanupOrphanedMenuItemsAndRecipes } from './lib/db';
import { useLiveQuery } from 'dexie-react-hooks';
import { useAutoBotBackup } from './hooks/useAutoBotBackup';
import {
  initLanServer,
  getNetworkInfo,
  isTauriEnvironment,
  playNewOrderChime,
  playGeneralNotificationChime,
  unlockNotificationAudio,
  triggerBrowserNotification,
  subscribeToNetworkEvents
} from './lib/networkSync';
import {
  playAlertChime,
  playChatChime,
  isNotificationForUser,
  isNotificationReadForUser,
  isChatMessageFromUser,
  isChatMessageVisibleToUser,
  getChatLastReadTimestamp,
  markChatReadForUser
} from './lib/chatNotificationService';
import { formatPosCurrency } from './lib/utils';
import { startServerDbSync, triggerServerDbSync, getAppExecutionMode, bootstrapTauriInstallerConfig, APP_BUILD_EDITION } from './lib/serverSync';

function MainApp() {
  const { currentUser, isLoading, logout, hasPermission } = useAuth();
  const { fiscalYears, activeFiscalYear, isClosedYear, setActiveFiscalYearById } = useFiscalYear();
  useAutoBotBackup(); // Background automated hourly database backup to Telegram & Bale bots

  const [activeTab, setActiveTab] = useState<TabType>('pos');
  const [pendingChatChannelId, setPendingChatChannelId] = useState<string | null>(null);
  const [queuedPosNetworkOrder, setQueuedPosNetworkOrder] = useState<NetworkOrder | null>(null);
  const [liveToast, setLiveToast] = useState<{
    kind: 'new_order' | 'waiter_call' | 'notification';
    title: string;
    subtitle: string;
    order?: NetworkOrder;
    targetTab?: TabType;
    channelId?: string;
    createdAt: number;
  } | null>(null);
  const seenOrderKeysRef = useRef<Set<string> | null>(null);
  const seenNotifKeysRef = useRef<Set<string> | null>(null);
  const [isSwitchUserOpen, setIsSwitchUserOpen] = useState(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isTabletMode, setIsTabletMode] = useState(false);
  const [isMobileQrOpen, setIsMobileQrOpen] = useState(false);
  const [isTauriModeModalOpen, setIsTauriModeModalOpen] = useState(false);
  const [tauriMode, setTauriMode] = useState<'server' | 'client' | 'standalone'>(() => getAppExecutionMode());
  const [isBackgroundSyncing, setIsBackgroundSyncing] = useState(false);
  const [, setCurrencyRenderTick] = useState(0);
  const [chatReadTick, setChatReadTick] = useState(0);

  // If running in Tauri desktop app and mode/server URL has not been configured yet, prompt user
  useEffect(() => {
    if (isTauriEnvironment()) {
      bootstrapTauriInstallerConfig().then((cfg) => {
        setTauriMode(getAppExecutionMode());
        if (cfg.edition === 'client') {
          if (!localStorage.getItem('arka_server_url')) {
            setIsTauriModeModalOpen(true);
          }
        } else if (cfg.edition === 'web' && !localStorage.getItem('arka_tauri_mode')) {
          setIsTauriModeModalOpen(true);
        }
      }).catch(() => {
        if (!localStorage.getItem('arka_tauri_mode') && APP_BUILD_EDITION === 'web') {
          setIsTauriModeModalOpen(true);
        }
      });
    }
    const handleOpenTauriMode = () => setIsTauriModeModalOpen(true);
    const handleCurrencyChanged = () => setCurrencyRenderTick(t => t + 1);
    const handleDbSynced = () => {
      cleanupOrphanedMenuItemsAndRecipes().catch(() => {});
      setCurrencyRenderTick(t => t + 1);
    };
    const handleSyncStatus = (ev: Event) => {
      const syncing = Boolean((ev as CustomEvent)?.detail?.syncing);
      setIsBackgroundSyncing(syncing);
    };
    window.addEventListener('open-tauri-mode-modal', handleOpenTauriMode);
    window.addEventListener('arka_currency_changed', handleCurrencyChanged);
    window.addEventListener('arka_db_synced', handleDbSynced);
    window.addEventListener('arka_sync_status', handleSyncStatus);
    return () => {
      window.removeEventListener('open-tauri-mode-modal', handleOpenTauriMode);
      window.removeEventListener('arka_currency_changed', handleCurrencyChanged);
      window.removeEventListener('arka_db_synced', handleDbSynced);
      window.removeEventListener('arka_sync_status', handleSyncStatus);
    };
  }, []);

  // Live queries for real-time notification & chat unread badges + synchronous currency unit cache sync
  const liveSettings = useLiveQuery(() => db.settings.toCollection().first());
  if (liveSettings?.currencyUnit && typeof window !== 'undefined') {
    if (localStorage.getItem('arka_currency_unit') !== liveSettings.currencyUnit) {
      localStorage.setItem('arka_currency_unit', liveSettings.currencyUnit);
    }
    const resolvedPosUnit = liveSettings.posCurrencyUnit || liveSettings.currencyUnit;
    if (localStorage.getItem('arka_pos_currency_unit') !== resolvedPosUnit) {
      localStorage.setItem('arka_pos_currency_unit', resolvedPosUnit);
    }
  }
  useEffect(() => {
    if (liveSettings?.currencyUnit) {
      localStorage.setItem('arka_currency_unit', liveSettings.currencyUnit);
      localStorage.setItem('arka_pos_currency_unit', liveSettings.posCurrencyUnit || liveSettings.currencyUnit);
      setCurrencyRenderTick(t => t + 1);
    }
  }, [liveSettings?.currencyUnit, liveSettings?.posCurrencyUnit]);

  const unreadNotificationsCount = useLiveQuery(async () => {
    const all = await db.systemNotifications.toArray();
    const unread = all.filter(
      n => isNotificationForUser(n, currentUser) && !isNotificationReadForUser(n, currentUser?.id)
    );
    const seenOrderKeys = new Set<string>();
    let count = 0;
    for (const n of unread) {
      if (n.type === 'new_order') {
        const key =
          (n.metadata?.tempId ? String(n.metadata.tempId) : '') ||
          (typeof n.category === 'string' && n.category.startsWith('order-') ? n.category.slice(6) : '') ||
          String(n.id || '');
        if (seenOrderKeys.has(key)) continue;
        seenOrderKeys.add(key);
      }
      count++;
    }
    return count;
  }, [currentUser?.id, currentUser?.username, currentUser?.name]) || 0;

  const livePendingOrders = useLiveQuery(
    () => db.networkOrders.where('status').equals('pending').toArray()
  );

  const liveUnreadNotifications = useLiveQuery(
    async () => {
      const all = await db.systemNotifications.toArray();
      return all.filter(
        n => isNotificationForUser(n, currentUser) && !isNotificationReadForUser(n, currentUser?.id)
      );
    },
    [currentUser?.id, currentUser?.username, currentUser?.name]
  );

  const openChatChannel = useCallback((channelId?: string) => {
    if (channelId) {
      setPendingChatChannelId(channelId);
    }
    markChatReadForUser(currentUser?.id, channelId);
    setActiveTab('chat');
    setLiveToast(null);
  }, [currentUser?.id]);

  const openNetworkOrderInPos = useCallback((order: NetworkOrder) => {
    setQueuedPosNetworkOrder({ ...order });
    setActiveTab('pos');
    setLiveToast(null);
  }, []);

  // Reset seen notifications baseline when switching accounts
  useEffect(() => {
    seenNotifKeysRef.current = null;
  }, [currentUser?.id]);

  // Unlock browser Web Audio globally on first user interaction + listen for OS push notification clicks
  useEffect(() => {
    unlockNotificationAudio();

    const handleNotificationNavigate = (detail?: { targetTab?: string; channelId?: string }) => {
      if (!detail) return;
      if (detail.targetTab === 'chat' || detail.channelId) {
        if (hasPermission('chat')) {
          openChatChannel(detail.channelId);
        }
        return;
      }
      if (detail.targetTab && hasPermission(detail.targetTab as TabType)) {
        setActiveTab(detail.targetTab as TabType);
      }
    };

    const onWindowNav = (ev: Event) => {
      handleNotificationNavigate((ev as CustomEvent)?.detail);
    };
    const onChatReadUpdated = () => {
      setChatReadTick((t) => t + 1);
    };
    const onSwMessage = (ev: MessageEvent) => {
      if (ev.data?.type === 'ARKA_NOTIFICATION_CLICK') {
        handleNotificationNavigate({
          targetTab: ev.data.targetTab,
          channelId: ev.data.channelId
        });
      }
    };

    window.addEventListener('arka_notification_navigate', onWindowNav);
    window.addEventListener('arka_chat_read_updated', onChatReadUpdated);
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', onSwMessage);
    }
    return () => {
      window.removeEventListener('arka_notification_navigate', onWindowNav);
      window.removeEventListener('arka_chat_read_updated', onChatReadUpdated);
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', onSwMessage);
      }
    };
  }, [hasPermission, openChatChannel]);

  // Real-time sound + toast + browser notification whenever an order arrives from QR menu / tablet
  const notifyIncomingOrder = useCallback((order: NetworkOrder) => {
    const key = order.tempId || String(order.id || '');
    if (key) {
      if (!seenOrderKeysRef.current) seenOrderKeysRef.current = new Set();
      if (seenOrderKeysRef.current.has(key)) return;
      seenOrderKeysRef.current.add(key);
    }

    const sourceLabel =
      order.source === 'waiter_tablet'
        ? `تبلت گارسون${order.waiterName ? ` (${order.waiterName})` : ''}`
        : order.source === 'customer_wallet'
        ? 'باشگاه / منو دیجیتال'
        : 'منوی بارکد میز';
    const title = `سفارش جدید از ${order.tableTitle || `میز ${order.tableNumber || 1}`}`;
    const itemSummary = (order.items || [])
      .slice(0, 3)
      .map(i => `${i.quantity}× ${i.name}`)
      .join('، ');
    const moreCount = (order.items || []).length > 3 ? ` (+${(order.items || []).length - 3} مورد دیگر)` : '';
    const subtitle = `${sourceLabel} • ${itemSummary}${moreCount} • جمع: ${formatPosCurrency(order.subtotal || 0)}`;

    playNewOrderChime();
    triggerBrowserNotification(title, subtitle, `order-${key}`, { targetTab: 'notifications' });
    setLiveToast({
      kind: 'new_order',
      title,
      subtitle,
      order,
      createdAt: Date.now()
    });
  }, []);

  useEffect(() => {
    if (!livePendingOrders) return;
    if (seenOrderKeysRef.current === null) {
      const initialSet = new Set<string>();
      const now = Date.now();
      for (const ord of livePendingOrders) {
        const key = ord.tempId || String(ord.id || '');
        const ageMs = ord.createdAt ? now - new Date(ord.createdAt).getTime() : 999999;
        if (key && ageMs > 12000) {
          initialSet.add(key);
        }
      }
      seenOrderKeysRef.current = initialSet;
    }

    const sortedNew = [...livePendingOrders].sort(
      (a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
    );
    for (const ord of sortedNew) {
      const key = ord.tempId || String(ord.id || '');
      if (key && !seenOrderKeysRef.current.has(key)) {
        notifyIncomingOrder(ord);
        break;
      }
    }
    // Mark remaining unseen keys so we don't fire back-to-back loops
    for (const ord of sortedNew) {
      const key = ord.tempId || String(ord.id || '');
      if (key) seenOrderKeysRef.current.add(key);
    }
  }, [livePendingOrders, notifyIncomingOrder]);

  useEffect(() => {
    if (!liveUnreadNotifications) return;
    if (seenNotifKeysRef.current === null) {
      const initialSet = new Set<string>();
      const now = Date.now();
      for (const n of liveUnreadNotifications) {
        const key = String(n.id || n.category || '');
        const ageMs = n.createdAt ? now - new Date(n.createdAt).getTime() : 999999;
        if (key && ageMs > 12000) {
          initialSet.add(key);
        }
      }
      seenNotifKeysRef.current = initialSet;
    }

    for (const n of liveUnreadNotifications) {
      const key = String(n.id || n.category || '');
      if (!key || seenNotifKeysRef.current.has(key)) continue;
      seenNotifKeysRef.current.add(key);

      if (n.type === 'new_order') {
        const orderKey = String(n.metadata?.tempId || n.metadata?.orderId || '');
        if (!seenOrderKeysRef.current) seenOrderKeysRef.current = new Set();
        if (!orderKey || !seenOrderKeysRef.current.has(orderKey)) {
          if (orderKey) seenOrderKeysRef.current.add(orderKey);
          playNewOrderChime();
          triggerBrowserNotification(n.title, n.message, `order-notif-${key}`, { targetTab: 'notifications' });
          setLiveToast({
            kind: 'new_order',
            title: n.title,
            subtitle: n.message,
            targetTab: 'notifications',
            createdAt: Date.now()
          });
        }
      } else if (n.type === 'waiter_call') {
        playAlertChime();
        triggerBrowserNotification(n.title, n.message, `waiter-${key}`, { targetTab: 'tables' });
        setLiveToast({
          kind: 'waiter_call',
          title: n.title,
          subtitle: n.message,
          createdAt: Date.now()
        });
      } else if (n.type === 'chat_message') {
        // Strictly ignore self-sent messages (already filtered, double-guarded here)
        if (!isNotificationForUser(n, currentUser)) continue;
        const chId = n.metadata?.channelId || n.category;
        const shouldAlert = activeTab !== 'chat' || (typeof document !== 'undefined' && document.hidden);
        if (shouldAlert) {
          playChatChime();
          triggerBrowserNotification(n.title, n.message, `chat-${key}`, {
            targetTab: 'chat',
            channelId: chId
          });
          if (activeTab !== 'chat') {
            setLiveToast({
              kind: 'notification',
              title: n.title,
              subtitle: n.message,
              targetTab: 'chat',
              channelId: chId,
              createdAt: Date.now()
            });
          }
        }
      } else {
        playGeneralNotificationChime();
        triggerBrowserNotification(n.title, n.message, `sys-${key}`, {
          targetTab: n.targetTab || 'notifications'
        });
        setLiveToast({
          kind: 'notification',
          title: n.title,
          subtitle: n.message,
          targetTab: (n.targetTab as TabType) || 'notifications',
          createdAt: Date.now()
        });
      }
    }
  }, [liveUnreadNotifications, activeTab, currentUser]);

  // Also subscribe to same-browser BroadcastChannel / localStorage events for zero-latency alerts
  useEffect(() => {
    return subscribeToNetworkEvents(
      (order) => notifyIncomingOrder(order),
      undefined,
      (tableNumber, title) => {
        playAlertChime();
        const label = title || `میز ${tableNumber}`;
        triggerBrowserNotification(`درخواست گارسون سر ${label}`, 'مشتری درخواست حضور گارسون ثبت کرد.', `waiter-tbl-${tableNumber}`);
        setLiveToast({
          kind: 'waiter_call',
          title: `درخواست گارسون سر ${label}`,
          subtitle: 'مشتری از منوی میز دکمه فراخوانی گارسون را زده است.',
          createdAt: Date.now()
        });
      }
    );
  }, [notifyIncomingOrder]);

  // Auto-dismiss floating live toast after 18s
  useEffect(() => {
    if (!liveToast) return;
    const t = setTimeout(() => setLiveToast(null), 18000);
    return () => clearTimeout(t);
  }, [liveToast]);

  // Always reset window scroll on tab change to prevent any layout offset
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [activeTab]);

  const unreadChatCount = useLiveQuery(async () => {
    try {
      const allMsgs = await db.chatMessages.toArray();
      let count = 0;
      for (const m of allMsgs) {
        if (!isChatMessageVisibleToUser(m, currentUser)) continue;
        if (isChatMessageFromUser(m, currentUser)) continue;
        const lastRead = getChatLastReadTimestamp(currentUser?.id, m.channelId);
        if (new Date(m.createdAt).getTime() > lastRead) {
          count++;
        }
      }
      return count;
    } catch {
      return 0;
    }
  }, [currentUser?.id, currentUser?.username, currentUser?.name, activeTab, chatReadTick]) || 0;

  // Initialize default settings and inventory on first load + start LAN server
  useEffect(() => {
    const initSystem = async () => {
      try {
        // 0. Load Windows Installer configuration (chosen Server Port or Client Server URL) first
        const instCfg = await bootstrapTauriInstallerConfig();

        // 1. If this instance is Server or Standalone (NOT Client), start embedded local LAN server FIRST
        // so that http://127.0.0.1:PORT is listening before startServerDbSync() runs on Windows Tauri
        const currentMode = getAppExecutionMode();
        if (currentMode !== 'client') {
          const currentSettings = await db.settings.toCollection().first();
          const activePort = instCfg.serverPort || currentSettings?.localServerPort || Number(localStorage.getItem('arka_active_lan_port')) || 3000;
          if (instCfg.serverPort && currentSettings && currentSettings.localServerPort !== instCfg.serverPort) {
            await db.settings.update(currentSettings.id || 1, { localServerPort: instCfg.serverPort }).catch(() => {});
          }
          await initLanServer(activePort);
          getNetworkInfo(activePort).then(info => {
            const valid = (info?.localIps || []).filter(
              ip => !ip.startsWith('127.') && ip !== '0.0.0.0' && !ip.startsWith('169.254.') && !ip.startsWith('192.168.56.')
            );
            if (valid.length > 0) {
              localStorage.setItem('arka_lan_ip', valid[0]);
            }
          }).catch(() => {});
        }

        // 2. Start real-time server database sync & pull/push central database
        await startServerDbSync();

        // 3. Guarantee standard Chart of Accounts, Raw Material Categories & Orphaned Items cleanup
        // (Client editions always pull these authoritatively from the central server upon login)
        if (currentMode !== 'client') {
          await ensureDefaultChartOfAccounts();
          await ensureDefaultRawMaterialCategories();
        }
        await cleanupOrphanedMenuItemsAndRecipes();

        const usersCount = await db.users.count();
        const settingsCount = await db.settings.count();
        if (settingsCount === 0 && usersCount > 0) {
          await db.settings.add({
            restaurantName: 'فروشگاه من',
            phone: '',
            address: '',
            website: '',
            instagram: '',
            telegram: '',
            logoUrl: '',
            taxEnabled: false,
            taxPercentage: 9,
            requireCustomerPhone: false,
            localServerPort: 3000
          });
        }
      } catch (err) {
        console.error('Failed to initialize LAN server info:', err);
      }
    };
    initSystem();
  }, []);

  // Ensure current active tab is permitted for current user
  useEffect(() => {
    if (currentUser && !hasPermission(activeTab)) {
      if (hasPermission('pos')) {
        setActiveTab('pos');
      } else if (hasPermission('tables')) {
        setActiveTab('tables');
      } else if (hasPermission('accounting')) {
        setActiveTab('accounting');
      } else if (hasPermission('reports')) {
        setActiveTab('reports');
      } else if (hasPermission('menu')) {
        setActiveTab('menu');
      } else {
        setActiveTab('pos');
      }
    }
  }, [currentUser, activeTab, hasPermission]);

  if (isLoading) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-slate-900 text-white font-sans" dir="rtl">
        <div className="flex flex-col items-center gap-3">
          <div className="w-12 h-12 border-4 border-blue-500 border-t-transparent rounded-full animate-spin"></div>
          <span className="text-sm font-medium text-slate-300">در حال بارگذاری سیستم آرکا...</span>
        </div>
      </div>
    );
  }

  // Not logged in -> Show Login Screen while enforcing Server Hardware License & Tauri Mode modals
  if (!currentUser) {
    return (
      <>
        <ServerLicenseModal />
        <LoginScreen />
        <TauriModeModal
          isOpen={isTauriModeModalOpen}
          onClose={() => {
            setIsTauriModeModalOpen(false);
            setTauriMode(getAppExecutionMode());
          }}
        />
      </>
    );
  }

  // Waiter Tablet Mode
  if (isTabletMode || currentUser.role === 'waiter') {
    return (
      <>
        <ServerLicenseModal />
        <WaiterTabletScreen 
          onBackToPos={currentUser.role === 'waiter' ? undefined : () => setIsTabletMode(false)} 
        />
      </>
    );
  }

  const navItems: { tab: TabType; icon: any; label: string; badge?: number; mobileOnly?: boolean }[] = [
    { tab: 'pos', icon: Store, label: 'صندوق' },
    { tab: 'tables', icon: QrCode, label: 'میز و بارکد' },
    { tab: 'chat', icon: MessageSquare, label: 'گفتگو', badge: unreadChatCount },
    { tab: 'notifications', icon: Bell, label: 'اعلان‌ها', badge: unreadNotificationsCount },
    { tab: 'menu', icon: UtensilsCrossed, label: 'منو' },
    { tab: 'accounting', icon: Calculator, label: 'حسابداری' },
    { tab: 'reports', icon: BarChart3, label: 'گزارشات' },
    { tab: 'customers', icon: Users, label: 'مشتریان' },
    { tab: 'users', icon: ShieldCheck, label: 'کاربران' },
    { tab: 'settings', icon: Settings, label: 'تنظیمات' },
  ];

  const permittedNavItems = navItems.filter(item => hasPermission(item.tab));

  const NavButton = ({ 
    tab, 
    icon: Icon, 
    label, 
    mobile,
    badge,
    onClickExtra
  }: { 
    tab: TabType; 
    icon: any; 
    label: string; 
    mobile?: boolean;
    badge?: number;
    onClickExtra?: () => void;
    key?: React.Key;
  }) => (
    <button
      onClick={() => {
        setActiveTab(tab);
        if (onClickExtra) onClickExtra();
      }}
      className={`relative flex flex-col items-center justify-center transition-all duration-150 cursor-pointer ${
        mobile 
          ? `flex-1 py-1.5 h-full active:scale-95 ${activeTab === tab ? 'text-[#007AFF] font-semibold' : 'text-neutral-400 hover:text-neutral-700 font-medium'}`
          : `py-1.5 px-1 rounded-xl w-full min-h-[48px] shrink-0 active:scale-[0.95] ${
              activeTab === tab
                ? 'bg-white text-neutral-950 shadow-[0_2px_8px_rgba(0,0,0,0.08),0_1px_2px_rgba(0,0,0,0.04)] border border-black/[0.04] font-semibold'
                : 'text-neutral-500 hover:text-neutral-900 hover:bg-black/[0.03] font-medium'
            }`
      }`}
    >
      <div className="relative">
        <Icon 
          size={mobile ? 20 : 19} 
          className={`${mobile ? 'mb-0.5' : 'mb-0.5'} ${activeTab === tab ? 'text-[#007AFF] stroke-[2.2]' : 'stroke-[1.8]'}`} 
        />
        {!!badge && badge > 0 && (
          <span className={`absolute -top-1 -right-2 min-w-[16px] h-[16px] px-1 text-[9px] font-bold flex items-center justify-center rounded-full text-white shadow-xs ${
            tab === 'notifications' ? 'bg-[#FF3B30] animate-pulse' : 'bg-[#007AFF]'
          }`}>
            {badge > 99 ? '99+' : badge}
          </span>
        )}
      </div>
      <span className={mobile ? 'text-[10px] tracking-tight' : 'text-[10px] tracking-tight leading-tight'}>{label}</span>
    </button>
  );

  return (
    <div className="flex flex-col h-screen h-[100dvh] w-full max-w-full bg-[#F5F5F7] overflow-hidden relative" dir="rtl">
      
      {/* Top Browser PWA Install Notification Bar */}
      <TopPWAInstallBar />

      {/* Subtle Non-Blocking Background Sync Progress Line */}
      {isBackgroundSyncing && (
        <div className="h-0.5 w-full bg-blue-100 overflow-hidden shrink-0 z-40" aria-label="در حال همگام‌سازی">
          <div className="h-full w-1/2 bg-[#007AFF] rounded-full animate-[pulse_1s_ease-in-out_infinite] mx-auto" />
        </div>
      )}

      <div className="flex flex-col md:flex-row flex-1 min-h-0 w-full overflow-hidden relative">

        {/* Soft Animated Cloud / Marble Ambient Background (ابرو باد رنگی ملو جهت نمایش برجسته شیشه) */}
        <div className="fixed inset-0 pointer-events-none z-0 overflow-hidden opacity-80 select-none" aria-hidden="true">
          <div className="absolute top-[-10%] right-[-5%] w-[650px] h-[650px] rounded-full bg-gradient-to-br from-[#007AFF]/25 via-[#5856D6]/20 to-[#FF2D55]/15 blur-[120px] animate-cloud-1"></div>
          <div className="absolute bottom-[-10%] left-[-5%] w-[750px] h-[750px] rounded-full bg-gradient-to-tr from-[#30B0C7]/25 via-[#34C759]/20 to-[#FF9500]/15 blur-[140px] animate-cloud-2"></div>
          <div className="absolute top-[25%] left-[25%] w-[550px] h-[550px] rounded-full bg-gradient-to-r from-[#AF52DE]/20 via-[#007AFF]/20 to-[#30B0C7]/15 blur-[110px] animate-cloud-3"></div>
        </div>

        {/* Sidebar Navigation (Desktop) - Apple Glass Material */}
        <aside className="hidden md:flex w-22 bg-white/80 backdrop-blur-2xl border-l border-black/[0.06] flex-col items-center py-2.5 justify-between shadow-[0_0_20px_rgba(0,0,0,0.02)] z-20 shrink-0 h-full max-h-screen overflow-hidden">
        
        {/* Top: Logo & Nav items */}
        <div className="flex flex-col items-center w-full min-h-0 flex-1 overflow-hidden">
          {/* Logo Squircle */}
          <div className="mb-2 flex flex-col items-center gap-0.5 shrink-0">
            <div className="w-10 h-10 rounded-xl overflow-hidden border border-black/[0.06] shadow-[0_4px_12px_rgba(0,122,255,0.2)] bg-gradient-to-tr from-[#007AFF] to-[#30B0C7] flex items-center justify-center p-0.5 transition-transform active:scale-95 cursor-pointer">
              <svg viewBox="0 0 100 100" className="w-full h-full" fill="none" xmlns="http://www.w3.org/2000/svg">
                <circle cx="50" cy="50" r="32" stroke="white" strokeWidth="2.5" strokeOpacity="0.2" strokeDasharray="6 4" />
                <path 
                  d="M50 28 L68 68 H58 L50 48 L42 68 H32 L50 28 Z" 
                  fill="white" 
                />
                <path 
                  d="M45 58 H55" 
                  stroke="white" 
                  strokeWidth="3.5" 
                  strokeLinecap="round" 
                />
                <circle cx="50" cy="42" r="3" fill="#ffffff" />
              </svg>
            </div>
            <span className="text-[9px] font-semibold text-neutral-800 tracking-tight">آرکا پوز</span>
          </div>

          {/* Navigation Items */}
          <div className="flex-1 min-h-0 flex flex-col items-center gap-1 overflow-y-auto w-full px-1.5 scrollbar-thin py-0.5">
            {permittedNavItems.map(item => (
              <NavButton 
                key={item.tab} 
                tab={item.tab} 
                icon={item.icon} 
                label={item.label} 
                badge={item.badge}
              />
            ))}
          </div>
        </div>

        {/* Bottom: Current User Info & Quick Actions */}
        <div className="w-full px-1.5 flex flex-col items-center pt-2 border-t border-black/[0.04] gap-1 shrink-0">
          
          {/* Global Fiscal Year Switcher (Desktop Sidebar) */}
          {fiscalYears.length > 0 && (
            <div
              className={`w-full rounded-lg border px-1 py-1 mb-0.5 flex flex-col gap-0.5 ${
                isClosedYear
                  ? 'bg-amber-50/90 border-amber-300 text-amber-900'
                  : 'bg-slate-50/90 border-slate-200 text-slate-800'
              }`}
              title={activeFiscalYear ? `${activeFiscalYear.title}${isClosedYear ? ' (بسته‌شده)' : ' (باز)'}` : 'انتخاب سال مالی'}
            >
              <div className="flex items-center justify-center gap-1 text-[8px] font-bold text-slate-500">
                {isClosedYear ? <Lock size={9} className="text-amber-600" /> : <Calendar size={9} className="text-indigo-600" />}
                <span>سال مالی</span>
              </div>
              <select
                value={activeFiscalYear?.id || ''}
                onChange={(e) => {
                  const id = Number(e.target.value);
                  if (id) setActiveFiscalYearById(id).catch(() => {});
                }}
                aria-label="انتخاب سال مالی"
                className="w-full bg-transparent text-center text-[10px] font-black outline-none cursor-pointer tabular-nums"
              >
                {fiscalYears.map((fy) => (
                  <option key={fy.id} value={fy.id}>
                    {fy.code}{fy.status === 'closed' ? ' (بسته)' : ''}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Execution Mode Selector (Server / Client) */}
          <button
            onClick={() => setIsTauriModeModalOpen(true)}
            className="w-full py-1 px-1 rounded-lg bg-indigo-50/80 hover:bg-indigo-100 active:scale-95 border border-indigo-200/80 text-indigo-900 flex items-center justify-center gap-1 text-[9px] font-bold transition-all cursor-pointer mb-0.5"
            title="پیکربندی حالت سرور مرکزی یا کلاینت متصل به سرور"
          >
            <Server size={11} className="text-indigo-600 shrink-0" />
            <span className="truncate">
              {tauriMode === 'server' ? 'سرور اصلی' : (tauriMode === 'client' ? 'کلاینت' : 'نقش سیستم')}
            </span>
          </button>

          <PWAInstallButton className="w-full justify-center text-[9px] py-1 px-1 mb-0.5" />

          {/* Quick buttons: Mobile QR & Tablet mode in 2 columns */}
          <div className="grid grid-cols-2 gap-1 w-full">
            <button
              onClick={() => setIsMobileQrOpen(true)}
              className="py-1 px-0.5 rounded-lg bg-black/[0.03] hover:bg-black/[0.06] active:scale-95 border border-black/[0.04] text-neutral-700 flex flex-col items-center justify-center gap-0.5 text-[9px] font-medium transition-all cursor-pointer"
              title="بارکد اتصال گوشی و وب‌اپلیکیشن (PWA)"
            >
              <Smartphone size={12} className="text-[#007AFF]" />
              <span className="truncate">موبایل</span>
            </button>
            <button
              onClick={() => setIsTabletMode(true)}
              className="py-1 px-0.5 rounded-lg bg-black/[0.03] hover:bg-black/[0.06] active:scale-95 border border-black/[0.04] text-neutral-700 flex flex-col items-center justify-center gap-0.5 text-[9px] font-medium transition-all cursor-pointer"
              title="حالت سفارش‌گیری تبلت"
            >
              <Tablet size={12} className="text-[#5856D6]" />
              <span className="truncate">تبلت</span>
            </button>
          </div>

          {/* Apple ID Profile Card */}
          <button
            onClick={() => setIsSwitchUserOpen(true)}
            title="تغییر کاربر فعال یا قفل سیستم"
            className="w-full p-1.5 rounded-xl bg-white/70 hover:bg-white active:scale-95 border border-black/[0.06] shadow-2xs flex items-center justify-center gap-1.5 transition-all cursor-pointer group"
          >
            <div className="w-6 h-6 rounded-full bg-gradient-to-tr from-[#007AFF] to-[#5856D6] text-white text-[10px] font-semibold flex items-center justify-center shadow-xs shrink-0">
              {(currentUser?.name || currentUser?.username || 'کاربر').charAt(0)}
            </div>
            <div className="flex flex-col text-right min-w-0">
              <span className="text-[10px] font-semibold text-neutral-800 truncate max-w-[48px] leading-tight">
                {(currentUser?.name || currentUser?.username || 'کاربر').split(' ')[0]}
              </span>
              <span className="text-[8px] text-[#007AFF] font-medium leading-tight truncate">
                {currentUser?.role ? ROLE_LABELS[currentUser.role] : ''}
              </span>
            </div>
          </button>

          <div className="flex items-center justify-center gap-1 w-full">
            <button
              onClick={() => setIsSwitchUserOpen(true)}
              className="p-1 rounded-lg text-neutral-400 hover:text-neutral-800 hover:bg-black/[0.04] active:scale-90 transition-all cursor-pointer"
              title="تغییر کاربر"
            >
              <UserCheck size={14} />
            </button>
            <button
              onClick={logout}
              className="p-1 rounded-lg text-neutral-400 hover:text-[#FF3B30] hover:bg-[#FF3B30]/10 active:scale-90 transition-all cursor-pointer"
              title="خروج از حساب"
            >
              <LogOut size={14} />
            </button>
          </div>
        </div>

      </aside>

      {/* Mobile Top Header - Clean & Spacious Native Style */}
      <header className="flex md:hidden bg-white/95 backdrop-blur-xl border-b border-black/[0.06] min-h-[44px] pt-[env(safe-area-inset-top,0px)] px-2 items-center justify-between gap-1.5 shadow-2xs z-30 shrink-0">
        <div className="flex items-center gap-1 min-w-0 flex-1">
          <button
            type="button"
            onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
            className="w-9 h-9 flex items-center justify-center text-neutral-700 hover:bg-black/[0.05] active:scale-95 rounded-xl cursor-pointer transition-all shrink-0"
            aria-label="باز کردن منو"
          >
            {isMobileMenuOpen ? <X size={19} /> : <MenuIcon size={19} />}
          </button>
          <span className="font-bold text-sm text-neutral-900 truncate">
            {navItems.find(n => n.tab === activeTab)?.label || 'آرکا پوز'}
          </span>
          {fiscalYears.length > 0 && activeFiscalYear && (fiscalYears.length > 1 || isClosedYear) && (
            <select
              value={activeFiscalYear.id || ''}
              onChange={(e) => {
                const id = Number(e.target.value);
                if (id) setActiveFiscalYearById(id).catch(() => {});
              }}
              aria-label="سال مالی فعال"
              className={`shrink-0 px-1.5 py-0.5 rounded-lg text-[10px] font-bold border outline-none tabular-nums cursor-pointer ${
                isClosedYear
                  ? 'bg-amber-50 border-amber-300 text-amber-800'
                  : 'bg-slate-100 border-slate-200 text-slate-700'
              }`}
            >
              {fiscalYears.map((fy) => (
                <option key={fy.id} value={fy.id}>
                  {fy.code}{fy.status === 'closed' ? '🔒' : ''}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          {/* Quick Notifications Button with Badge */}
          <button
            type="button"
            onClick={() => setActiveTab('notifications')}
            className={`relative w-9 h-9 flex items-center justify-center rounded-xl transition-all cursor-pointer active:scale-95 ${
              activeTab === 'notifications'
                ? 'bg-[#007AFF] text-white shadow-xs'
                : 'text-neutral-700 hover:bg-black/[0.05]'
            }`}
            title="اعلان‌ها و رویدادهای سیستم"
            aria-label="اعلان‌ها"
          >
            <Bell size={18} />
            {unreadNotificationsCount > 0 && (
              <span className="absolute top-0.5 right-0.5 min-w-[15px] h-[15px] px-1 text-[9px] font-bold bg-[#FF3B30] text-white rounded-full flex items-center justify-center shadow-xs">
                {unreadNotificationsCount > 99 ? '99+' : unreadNotificationsCount}
              </span>
            )}
          </button>

          {/* Quick Chat Button with Badge */}
          <button
            type="button"
            onClick={() => {
              setActiveTab('chat');
            }}
            className={`relative w-9 h-9 flex items-center justify-center rounded-xl transition-all cursor-pointer active:scale-95 ${
              activeTab === 'chat'
                ? 'bg-[#007AFF] text-white shadow-xs'
                : 'text-neutral-700 hover:bg-black/[0.05]'
            }`}
            title="گفتگو و تبادل پیام پرسنل"
            aria-label="پیام‌ها"
          >
            <MessageSquare size={18} />
            {unreadChatCount > 0 && (
              <span className="absolute top-0.5 right-0.5 min-w-[15px] h-[15px] px-1 text-[9px] font-bold bg-[#007AFF] text-white rounded-full flex items-center justify-center shadow-xs">
                {unreadChatCount > 99 ? '99+' : unreadChatCount}
              </span>
            )}
          </button>

          {/* Current user mobile avatar */}
          <button
            type="button"
            onClick={() => setIsSwitchUserOpen(true)}
            className="w-9 h-9 flex items-center justify-center rounded-xl cursor-pointer active:scale-95 transition-all"
            aria-label="تغییر کاربر"
          >
            <div className="w-6.5 h-6.5 rounded-full bg-gradient-to-tr from-[#007AFF] to-[#5856D6] text-white text-[11px] font-bold flex items-center justify-center shadow-2xs">
              {(currentUser?.name || currentUser?.username || 'ک').charAt(0)}
            </div>
          </button>
        </div>
      </header>

      {/* Mobile Extended Drawer Menu (Apple Sheet Style) */}
      {isMobileMenuOpen && (
        <div 
          className="fixed inset-0 z-[90] bg-black/35 backdrop-blur-sm flex md:hidden animate-in fade-in"
          onClick={() => setIsMobileMenuOpen(false)}
        >
          <div 
            className="w-[min(82vw,310px)] bg-white h-full max-h-[100dvh] pt-[max(env(safe-area-inset-top,0px),12px)] pb-[max(env(safe-area-inset-bottom,0px),12px)] px-4 flex flex-col shadow-2xl border-l border-black/[0.06] overflow-hidden"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-black/[0.06] shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-10 h-10 rounded-2xl bg-gradient-to-tr from-[#007AFF] to-[#30B0C7] text-white font-semibold flex items-center justify-center text-sm shadow-sm shrink-0">
                  آ
                </div>
                <div className="min-w-0">
                  <h3 className="font-bold text-sm text-neutral-900 truncate">نرم‌افزار آرکا</h3>
                  <p className="text-[11px] text-neutral-500 truncate">{currentUser?.name || currentUser?.username}</p>
                </div>
              </div>
              <button 
                type="button"
                onClick={() => setIsMobileMenuOpen(false)}
                className="w-9 h-9 flex items-center justify-center text-neutral-500 hover:bg-black/[0.05] rounded-xl active:scale-90 transition-all cursor-pointer shrink-0"
                aria-label="بستن منو"
              >
                <X size={20} />
              </button>
            </div>

            <div className="flex-1 min-h-0 py-3 space-y-1 overflow-y-auto scrollbar-none">
              {permittedNavItems.map(item => {
                const Icon = item.icon;
                const isActive = activeTab === item.tab;
                return (
                  <button
                    key={item.tab}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.tab);
                      setIsMobileMenuOpen(false);
                    }}
                    className={`w-full min-h-[44px] flex items-center justify-between px-3.5 py-2.5 rounded-xl text-sm transition-all cursor-pointer active:scale-[0.98] ${
                      isActive
                        ? 'bg-[#007AFF] text-white font-bold shadow-[0_2px_8px_rgba(0,122,255,0.28)]'
                        : 'text-neutral-800 hover:bg-black/[0.04] font-medium'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <Icon size={19} className={isActive ? 'text-white' : 'text-neutral-500'} />
                      <span>{item.label}</span>
                    </div>
                    {!!item.badge && item.badge > 0 && (
                      <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${
                        isActive 
                          ? 'bg-white text-[#007AFF]' 
                          : item.tab === 'notifications' 
                            ? 'bg-[#FF3B30] text-white' 
                            : 'bg-[#007AFF] text-white'
                      }`}>
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })}

              {/* Quick Modes moved out of cramped mobile top bar */}
              <div className="pt-3 mt-2 border-t border-black/[0.06] grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsMobileMenuOpen(false);
                    setIsMobileQrOpen(true);
                  }}
                  className="min-h-[42px] px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer active:scale-95 transition-all"
                >
                  <Smartphone size={15} className="text-[#007AFF]" />
                  <span>اتصال گوشی / QR</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsMobileMenuOpen(false);
                    setIsTabletMode(true);
                  }}
                  className="min-h-[42px] px-3 py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-800 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer active:scale-95 transition-all"
                >
                  <Tablet size={15} className="text-indigo-600" />
                  <span>حالت گارسون</span>
                </button>
              </div>
            </div>

            <div className="pt-3 border-t border-black/[0.06] space-y-2 shrink-0">
              {fiscalYears.length > 0 && (
                <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-700 flex items-center gap-1.5 shrink-0">
                    {isClosedYear ? <Lock size={13} className="text-amber-600" /> : <Calendar size={13} className="text-indigo-600" />}
                    سال مالی:
                  </span>
                  <select
                    value={activeFiscalYear?.id || ''}
                    onChange={(e) => {
                      const id = Number(e.target.value);
                      if (id) setActiveFiscalYearById(id).catch(() => {});
                    }}
                    className="px-2 py-1.5 rounded-lg bg-white border border-slate-300 text-xs font-bold text-slate-900 tabular-nums min-w-0"
                  >
                    {fiscalYears.map((fy) => (
                      <option key={fy.id} value={fy.id}>
                        {fy.title}{fy.status === 'closed' ? ' (بسته)' : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <PWAInstallButton className="w-full min-h-[40px] py-2 text-xs justify-center" />

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsMobileMenuOpen(false);
                    setIsSwitchUserOpen(true);
                  }}
                  className="min-h-[42px] flex items-center justify-center gap-1.5 py-2 rounded-xl bg-black/[0.05] hover:bg-black/[0.08] text-neutral-800 text-xs font-bold transition-all cursor-pointer active:scale-[0.98]"
                >
                  <UserCheck size={15} />
                  <span>تغییر کاربر</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setIsMobileMenuOpen(false);
                    logout();
                  }}
                  className="min-h-[42px] flex items-center justify-center gap-1.5 py-2 rounded-xl bg-[#FF3B30]/10 hover:bg-[#FF3B30]/15 text-[#FF3B30] text-xs font-bold transition-all cursor-pointer active:scale-[0.98]"
                >
                  <LogOut size={15} />
                  <span>خروج</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <main className="flex-1 min-w-0 max-w-full min-h-0 flex flex-col overflow-hidden bg-transparent relative">
        {isClosedYear && activeFiscalYear && (
          <div className="bg-amber-50 border-b border-amber-200 px-3 sm:px-5 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] sm:text-xs text-amber-900 shrink-0 z-20" dir="rtl">
            <div className="flex items-center gap-1.5 font-bold">
              <Lock size={13} className="text-amber-700 shrink-0" />
              <span>
                در حال مشاهده «{activeFiscalYear.title}» (بسته‌شده / قطعی) هستید — ثبت یا تغییر اسناد جدید در این دوره قفل است.
              </span>
            </div>
            {fiscalYears.some(f => f.status === 'open') && (
              <button
                type="button"
                onClick={() => {
                  const openFy = [...fiscalYears].reverse().find(f => f.status === 'open');
                  if (openFy?.id) setActiveFiscalYearById(openFy.id).catch(() => {});
                }}
                className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-black text-[11px] cursor-pointer transition-colors"
              >
                بازگشت به سال مالی باز
              </button>
            )}
          </div>
        )}
        {activeTab === 'pos' && hasPermission('pos') && (
          <POSScreen
            queuedNetworkOrder={queuedPosNetworkOrder}
            onConsumeQueuedNetworkOrder={() => setQueuedPosNetworkOrder(null)}
          />
        )}
        {activeTab === 'tables' && hasPermission('tables') && (
          <TablesScreen onLoadOrderToPos={(order) => openNetworkOrderInPos(order)} />
        )}
        {activeTab === 'chat' && hasPermission('chat') && (
          <ChatScreen
            initialChannelId={pendingChatChannelId}
            onChannelConsumed={() => setPendingChatChannelId(null)}
          />
        )}
        {activeTab === 'notifications' && hasPermission('notifications') && (
          <NotificationsScreen
            onNavigateTab={(tab) => setActiveTab(tab)}
            onOpenChatChannel={(chId) => openChatChannel(chId)}
            onOpenOrderInPos={(order) => openNetworkOrderInPos(order)}
          />
        )}
        {activeTab === 'menu' && hasPermission('menu') && <MenuManagerScreen />}
        {activeTab === 'accounting' && hasPermission('accounting') && <AccountingScreen />}
        {activeTab === 'reports' && hasPermission('reports') && <ReportsScreen />}
        {activeTab === 'customers' && hasPermission('customers') && <CustomersScreen />}
        {activeTab === 'users' && hasPermission('users') && <UsersScreen />}
        {activeTab === 'settings' && hasPermission('settings') && <SettingsScreen />}
      </main>

      </div>

      {/* Bottom Navigation (Mobile iOS Tab Bar Style with Safe Area Inset) */}
      <nav 
        className="flex md:hidden bg-white/95 backdrop-blur-xl border-t border-black/[0.06] shrink-0 z-30 justify-around items-center px-1 shadow-[0_-2px_12px_rgba(0,0,0,0.03)] w-full min-h-[52px] pb-[max(env(safe-area-inset-bottom,0px),4px)] pt-0.5"
      >
        {/* Tab 1: POS */}
        {hasPermission('pos') && (
          <NavButton tab="pos" icon={Store} label="صندوق" mobile />
        )}

        {/* Tab 2: Tables */}
        {hasPermission('tables') && (
          <NavButton tab="tables" icon={QrCode} label="میزها" mobile />
        )}

        {/* Tab 3: Accounting */}
        {hasPermission('accounting') && (
          <NavButton tab="accounting" icon={Calculator} label="حسابداری" mobile />
        )}

        {/* Tab 4: Messages / Notifications */}
        {(hasPermission('chat') || hasPermission('notifications')) && (
          <NavButton 
            tab={hasPermission('chat') ? 'chat' : 'notifications'} 
            icon={hasPermission('chat') ? MessageSquare : Bell} 
            label={hasPermission('chat') ? 'پیام‌ها' : 'اعلان‌ها'} 
            badge={hasPermission('chat') ? unreadChatCount : unreadNotificationsCount}
            mobile 
          />
        )}

        {/* Tab 5: More (سایر بخش‌ها / باز کردن منو) */}
        <button
          onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
          className={`relative flex flex-col items-center justify-center flex-1 py-1 h-full active:scale-95 transition-all cursor-pointer ${
            isMobileMenuOpen || !['pos', 'tables', 'accounting', 'chat', 'notifications'].includes(activeTab)
              ? 'text-[#007AFF] font-bold'
              : 'text-neutral-500 hover:text-neutral-800 font-medium'
          }`}
          title="منوی کامل بخش‌ها"
        >
          <div className="relative">
            <MenuIcon 
              size={20} 
              className={`mb-0.5 ${
                isMobileMenuOpen || !['pos', 'tables', 'accounting', 'chat', 'notifications'].includes(activeTab)
                  ? 'text-[#007AFF] stroke-[2.2]'
                  : 'stroke-[1.8]'
              }`} 
            />
          </div>
          <span className="text-[10px] tracking-tight">سایر بخش‌ها</span>
        </button>
      </nav>

      {/* Switch User Modal */}
      <SwitchUserModal
        isOpen={isSwitchUserOpen}
        onClose={() => setIsSwitchUserOpen(false)}
      />

      {/* Mobile App & PWA QR Modal */}
      <MobileAppQrModal 
        isOpen={isMobileQrOpen}
        onClose={() => setIsMobileQrOpen(false)}
      />

      {/* PWA In-App Install Banner */}
      <PWAInstallBanner />

      {/* Hardware-Locked Server Offline License Barrier */}
      <ServerLicenseModal />

      {/* Tauri Mode Selection Modal (Server with Password / Client with Server Address) */}
      <TauriModeModal 
        isOpen={isTauriModeModalOpen} 
        onClose={() => {
          setIsTauriModeModalOpen(false);
          setTauriMode(getAppExecutionMode());
        }} 
      />

      {/* Floating Real-Time Order & Waiter Notification Toast (Visible across all screens) */}
      {liveToast && (
        <div
          className="fixed top-4 left-4 right-4 sm:left-6 sm:right-auto sm:max-w-md z-[120] animate-in slide-in-from-top-4 fade-in duration-300"
          dir="rtl"
        >
          <div
            className={`rounded-2xl shadow-2xl border p-3.5 sm:p-4 backdrop-blur-xl flex flex-col gap-2.5 ${
              liveToast.kind === 'new_order'
                ? 'bg-gradient-to-br from-amber-500 via-amber-600 to-orange-600 text-white border-amber-300/60'
                : liveToast.kind === 'waiter_call'
                ? 'bg-gradient-to-br from-rose-600 to-red-600 text-white border-rose-300/60'
                : 'bg-gradient-to-br from-blue-600 to-indigo-600 text-white border-blue-300/60'
            }`}
          >
            <div className="flex items-start justify-between gap-2.5">
              <div className="flex items-start gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-white/20 flex items-center justify-center shrink-0 animate-bounce">
                  <BellRing size={18} />
                </div>
                <div className="min-w-0">
                  <div className="text-xs sm:text-sm font-black leading-snug">{liveToast.title}</div>
                  <div className="text-[11px] text-white/95 mt-0.5 leading-relaxed line-clamp-2">
                    {liveToast.subtitle}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setLiveToast(null)}
                className="w-7 h-7 rounded-lg bg-white/15 hover:bg-white/25 flex items-center justify-center text-white shrink-0 cursor-pointer"
                aria-label="بستن اعلان"
              >
                <X size={14} />
              </button>
            </div>

            <div className="flex items-center justify-end gap-2">
              {liveToast.order && hasPermission('pos') && (
                <button
                  type="button"
                  onClick={() => liveToast.order && openNetworkOrderInPos(liveToast.order)}
                  className="px-3.5 py-1.5 rounded-xl bg-white text-amber-950 hover:bg-amber-50 text-xs font-extrabold shadow-sm flex items-center gap-1.5 cursor-pointer active:scale-95 transition-all"
                >
                  <CheckCircle2 size={14} className="text-emerald-600" />
                  <span>باز کردن و تایید در صندوق</span>
                </button>
              )}
              {liveToast.kind === 'waiter_call' && hasPermission('tables') && (
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('tables');
                    setLiveToast(null);
                  }}
                  className="px-3.5 py-1.5 rounded-xl bg-white text-rose-900 hover:bg-rose-50 text-xs font-extrabold shadow-sm cursor-pointer active:scale-95 transition-all"
                >
                  مشاهده میزها
                </button>
              )}
              {!liveToast.order && liveToast.targetTab && hasPermission(liveToast.targetTab) && (
                <button
                  type="button"
                  onClick={() => {
                    if (liveToast.targetTab === 'chat') {
                      openChatChannel(liveToast.channelId);
                    } else if (liveToast.targetTab) {
                      setActiveTab(liveToast.targetTab);
                    }
                    setLiveToast(null);
                  }}
                  className="px-3.5 py-1.5 rounded-xl bg-white text-slate-900 hover:bg-slate-50 text-xs font-extrabold shadow-sm cursor-pointer active:scale-95 transition-all"
                >
                  {liveToast.targetTab === 'chat' ? 'مشاهده و پاسخ' : 'مشاهده اعلان'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

    </div>
  );
}

export default function App() {
  const urlParams = new URLSearchParams(window.location.search);
  const mode = urlParams.get('mode');
  const tableParam = urlParams.get('table');
  const subParam = urlParams.get('sub');

  // Ensure real-time server database synchronization runs across all views (mobile menu, waiter tablet, POS, customer wallet)
  useEffect(() => {
    startServerDbSync();
  }, []);

  // Customer Digital Menu & Customer Club Wallet Portal via QR code or personal link (?mode=menu, ?mode=wallet, ?sub=X, or ?table=X)
  if (mode === 'menu' || mode === 'wallet' || subParam || (tableParam && mode !== 'waiter')) {
    return (
      <CustomerMenuView
        tableNumber={tableParam ? parseInt(tableParam, 10) : undefined}
        initialViewMode={mode === 'wallet' || !!subParam ? 'wallet' : 'menu'}
      />
    );
  }

  // Staff Waiter Tablet direct link (?mode=waiter)
  if (mode === 'waiter') {
    return (
      <AuthProvider>
        <WaiterTabletScreen onBackToPos={() => { window.location.href = window.location.pathname; }} />
        <PWAInstallBanner />
      </AuthProvider>
    );
  }

  return (
    <AuthProvider>
      <FiscalYearProvider>
        <MainApp />
      </FiscalYearProvider>
    </AuthProvider>
  );
}
