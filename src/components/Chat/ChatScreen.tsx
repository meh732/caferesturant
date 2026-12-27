import React, { useState, useRef, useEffect, useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Send, Mic, Paperclip, FileText,
  BarChart3, RefreshCw, Download, Play, Pause,
  Users, MessageSquare, AlertCircle, Sparkles,
  TrendingUp, ShoppingBag, ShieldCheck, Volume2,
  Bell, BellRing, Search, UserCheck, Lock, X
} from 'lucide-react';
import { db, ChatAttachment, User, UserRole } from '../../lib/db';
import {
  sendChatMessage,
  buildDirectChannelId,
  isDirectChannel,
  parseDirectChannelIds,
  markChatReadForUser,
  markChatChannelNotificationsAsRead,
  getChatLastReadTimestamp,
  isChatMessageFromUser
} from '../../lib/chatNotificationService';
import {
  getBrowserNotificationPermissionState,
  requestBrowserNotificationPermission,
  triggerBrowserNotification,
  unlockNotificationAudio,
  PushPermissionState
} from '../../lib/networkSync';
import { useAuth } from '../../context/AuthContext';
import { format as formatJalali } from 'date-fns-jalali';
import { formatCurrency, posToAccountingAmount } from '../../lib/utils';
import { compressImageFile } from '../../lib/dbCompression';

const CHANNELS = [
  { id: 'general', name: 'عمومی و پرسنل', icon: Users, color: 'text-[#007AFF] bg-[#007AFF]/10' },
  { id: 'kitchen', name: 'آشپزخانه و بار', icon: Sparkles, color: 'text-[#FF9500] bg-[#FF9500]/10' },
  { id: 'waiters', name: 'گارسون‌ها و سالن', icon: ShoppingBag, color: 'text-[#34C759] bg-[#34C759]/10' },
  { id: 'management', name: 'مدیریت و مالی', icon: ShieldCheck, color: 'text-[#5856D6] bg-[#5856D6]/10' },
];

const SHORT_ROLE_LABELS: Record<UserRole, string> = {
  admin: 'مدیر کل',
  accountant: 'حسابدار',
  cashier: 'صندوق‌دار',
  stock: 'انباردار',
  waiter: 'گارسون',
};

const ROLE_AVATAR_STYLES: Record<UserRole, string> = {
  admin: 'bg-[#007AFF]/12 text-[#007AFF]',
  accountant: 'bg-[#5856D6]/12 text-[#5856D6]',
  cashier: 'bg-[#34C759]/12 text-[#15803d]',
  stock: 'bg-[#FF9500]/12 text-[#c2410c]',
  waiter: 'bg-sky-500/12 text-sky-700',
};

function detectSupportedAudioMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
    'audio/ogg'
  ];
  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {}
  }
  return '';
}

interface ChatScreenProps {
  initialChannelId?: string | null;
  onChannelConsumed?: () => void;
}

export default function ChatScreen({ initialChannelId, onChannelConsumed }: ChatScreenProps) {
  const { currentUser } = useAuth();
  const [selectedChannel, setSelectedChannel] = useState<string>(() => initialChannelId || 'general');
  const [mobileListTab, setMobileListTab] = useState<'users' | 'channels'>(() =>
    initialChannelId && isDirectChannel(initialChannelId) ? 'users' : 'users'
  );
  const [userSearch, setUserSearch] = useState('');
  const [inputText, setInputText] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [pendingAttachments, setPendingAttachments] = useState<ChatAttachment[]>([]);
  const [showReportPicker, setShowReportPicker] = useState(false);

  // Voice recording & mic permission state
  const [isRecording, setIsRecording] = useState(false);
  const [isRequestingMic, setIsRequestingMic] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [micFeedback, setMicFeedback] = useState<{ type: 'error' | 'info'; text: string } | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recordingStartRef = useRef<number>(0);
  const isCancellingRef = useRef<boolean>(false);

  // Push notification state
  const [pushPerm, setPushPerm] = useState<PushPermissionState>(() => getBrowserNotificationPermissionState());
  const [pushFeedback, setPushFeedback] = useState<string | null>(null);

  // Audio playback state
  const [playingAudioId, setPlayingAudioId] = useState<number | null>(null);
  const audioElementsRef = useRef<{ [key: number]: HTMLAudioElement }>({});

  const fileInputRef = useRef<HTMLInputElement>(null);
  const messageListRef = useRef<HTMLDivElement>(null);

  // Apply external channel navigation (e.g., from Notifications or Push Notification click)
  useEffect(() => {
    if (initialChannelId) {
      setSelectedChannel(initialChannelId);
      setMobileListTab(isDirectChannel(initialChannelId) ? 'users' : 'channels');
      onChannelConsumed?.();
    }
  }, [initialChannelId, onChannelConsumed]);

  // All defined users in the system (for direct chat directory)
  const allUsers = useLiveQuery(() => db.users.toArray(), []) || [];

  const otherActiveUsers = useMemo(() => {
    return allUsers
      .filter((u) => u.isActive !== false && u.id !== undefined && Number(u.id) !== Number(currentUser?.id))
      .sort((a, b) => (a.name || a.username || '').localeCompare(b.name || b.username || '', 'fa'));
  }, [allUsers, currentUser?.id]);

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    if (!q) return otherActiveUsers;
    return otherActiveUsers.filter((u) => {
      const roleTitle = SHORT_ROLE_LABELS[u.role] || '';
      return (
        (u.name || '').toLowerCase().includes(q) ||
        (u.username || '').toLowerCase().includes(q) ||
        roleTitle.toLowerCase().includes(q)
      );
    });
  }, [otherActiveUsers, userSearch]);

  // All messages visible to current user (used for unread counts & last-message previews)
  const allChatMessages = useLiveQuery(() => db.chatMessages.orderBy('createdAt').toArray(), []) || [];

  // Messages strictly in the selected channel / DM
  const messages = useMemo(() => {
    return allChatMessages.filter((m) => m.channelId === selectedChannel);
  }, [allChatMessages, selectedChannel]);

  // Per-channel unread counts & last message preview (excluding sender's own messages!)
  const { unreadByChannel, lastMessageByChannel } = useMemo(() => {
    const counts: Record<string, number> = {};
    const lastByCh: Record<string, { text: string; createdAt: Date }> = {};

    for (const msg of allChatMessages) {
      const ch = msg.channelId || 'general';
      const previewText = msg.voiceNote
        ? 'پیام صوتی'
        : msg.content
        ? msg.content
        : msg.attachments?.length
        ? 'فایل پیوست'
        : '';
      lastByCh[ch] = { text: previewText, createdAt: msg.createdAt };

      if (ch === selectedChannel) continue;
      if (isChatMessageFromUser(msg, currentUser)) continue;

      const chLastRead = getChatLastReadTimestamp(currentUser?.id, ch);
      const msgTime = new Date(msg.createdAt).getTime();
      if (msgTime > chLastRead) {
        counts[ch] = (counts[ch] || 0) + 1;
      }
    }
    return { unreadByChannel: counts, lastMessageByChannel: lastByCh };
  }, [allChatMessages, selectedChannel, currentUser]);

  // Mark active channel + its notifications as read whenever user opens it or new messages arrive
  useEffect(() => {
    markChatReadForUser(currentUser?.id, selectedChannel);
    markChatChannelNotificationsAsRead(selectedChannel, currentUser).catch(() => {});
  }, [selectedChannel, messages.length, currentUser]);

  // Scroll message container to bottom cleanly
  useEffect(() => {
    if (messageListRef.current) {
      messageListRef.current.scrollTop = messageListRef.current.scrollHeight;
    }
  }, [messages.length, selectedChannel]);

  // Clean up mic streams, timers, and audio elements on unmount
  useEffect(() => {
    return () => {
      if (recordingTimerRef.current) clearInterval(recordingTimerRef.current);
      try {
        if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
          isCancellingRef.current = true;
          mediaRecorderRef.current.stop();
        }
      } catch {}
      try {
        mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
      } catch {}
      Object.values(audioElementsRef.current).forEach((el) => {
        try {
          el.pause();
        } catch {}
      });
    };
  }, []);

  // Resolve current conversation metadata (either a group channel or a direct user conversation)
  const activeDirectUser: User | null = useMemo(() => {
    if (!isDirectChannel(selectedChannel) || currentUser?.id === undefined) return null;
    const pair = parseDirectChannelIds(selectedChannel);
    if (!pair) return null;
    const otherId = pair[0] === Number(currentUser.id) ? pair[1] : pair[0];
    return allUsers.find((u) => Number(u.id) === otherId) || null;
  }, [selectedChannel, currentUser?.id, allUsers]);

  const currentChannelInfo = useMemo(() => {
    if (activeDirectUser) {
      return {
        id: selectedChannel,
        name: activeDirectUser.name || activeDirectUser.username,
        subtitle: `${SHORT_ROLE_LABELS[activeDirectUser.role] || 'پرسنل'} • گفتگوی خصوصی`,
        isDirect: true,
        role: activeDirectUser.role,
        icon: UserCheck,
        color: ROLE_AVATAR_STYLES[activeDirectUser.role] || 'bg-[#007AFF]/12 text-[#007AFF]'
      };
    }
    const ch = CHANNELS.find((c) => c.id === selectedChannel) || CHANNELS[0];
    return {
      id: ch.id,
      name: ch.name,
      subtitle: 'کانال گروهی • پیام‌ها، ویس و گزارش‌ها به‌صورت لحظه‌ای ارسال می‌شوند',
      isDirect: false,
      role: undefined,
      icon: ch.icon,
      color: ch.color
    };
  }, [activeDirectUser, selectedChannel]);

  const selectDirectUser = (user: User) => {
    if (currentUser?.id === undefined || user.id === undefined) return;
    const dmId = buildDirectChannelId(currentUser.id, user.id);
    setSelectedChannel(dmId);
    setShowReportPicker(false);
  };

  // Push Notification permission activation directly from Chat
  const handleEnablePushNotifications = async () => {
    setPushFeedback(null);
    unlockNotificationAudio();
    const res = await requestBrowserNotificationPermission();
    setPushPerm(res);

    if (res === 'granted') {
      triggerBrowserNotification(
        'پوش نوتیفیکیشن آرکا فعال شد',
        'از این پس پیام‌های چت و اعلان‌های جدید به‌صورت فوری روی دستگاه نمایش داده می‌شوند.',
        'arka-push-enabled',
        { targetTab: 'chat', channelId: selectedChannel }
      );
      setPushFeedback('پوش نوتیفیکیشن با موفقیت فعال شد.');
      setTimeout(() => setPushFeedback(null), 4000);
    } else if (res === 'denied') {
      setPushFeedback('دسترسی اعلان توسط مرورگر مسدود شده است. از آیکون قفل کنار آدرس سایت، گزینه Notifications را روی Allow قرار دهید.');
    } else if (res === 'insecure') {
      setPushFeedback('برای فعال‌سازی پوش نوتیفیکیشن روی گوشی، باز کردن سایت با آدرس امن HTTPS (یا localhost) لازم است.');
    } else if (res === 'unsupported') {
      setPushFeedback('این مرورگر از پوش نوتیفیکیشن پشتیبانی نمی‌کند.');
    }
  };

  // Voice Recording with explicit Microphone permission request & cross-browser MIME support
  const startRecording = async () => {
    if (isRecording || isRequestingMic) return;
    setMicFeedback(null);

    if (typeof window !== 'undefined' && !window.isSecureContext && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
      setMicFeedback({
        type: 'error',
        text: 'مرورگر برای دسترسی به میکروفون و ضبط ویس روی گوشی به اتصال امن HTTPS نیاز دارد.'
      });
      return;
    }

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      setMicFeedback({
        type: 'error',
        text: 'مرورگر این دستگاه از ضبط صدا (میکروفون) پشتیبانی نمی‌کند.'
      });
      return;
    }

    if (typeof MediaRecorder === 'undefined') {
      setMicFeedback({
        type: 'error',
        text: 'قابلیت ضبط صدای مرورگر (MediaRecorder) در این نسخه فعال نیست.'
      });
      return;
    }

    setIsRequestingMic(true);
    try {
      // Request microphone access directly inside click gesture so native OS/browser permission dialog opens immediately
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });

      mediaStreamRef.current = stream;
      audioChunksRef.current = [];
      isCancellingRef.current = false;

      const preferredMime = detectSupportedAudioMimeType();
      let mediaRecorder: MediaRecorder;
      try {
        mediaRecorder = new MediaRecorder(
          stream,
          preferredMime
            ? { mimeType: preferredMime, audioBitsPerSecond: 24000 }
            : { audioBitsPerSecond: 24000 }
        );
      } catch {
        mediaRecorder = preferredMime
          ? new MediaRecorder(stream, { mimeType: preferredMime })
          : new MediaRecorder(stream);
      }
      mediaRecorderRef.current = mediaRecorder;

      const targetChannelId = selectedChannel;
      const targetRecipientId = activeDirectUser?.id;
      const targetRecipientName = activeDirectUser ? (activeDirectUser.name || activeDirectUser.username) : undefined;

      mediaRecorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          audioChunksRef.current.push(e.data);
        }
      };

      mediaRecorder.onstop = async () => {
        const wasCancelled = isCancellingRef.current;
        const durationSec = Math.max(1, Math.round((Date.now() - recordingStartRef.current) / 1000));
        const finalMime = mediaRecorder.mimeType || preferredMime || 'audio/webm';
        const chunks = [...audioChunksRef.current];
        audioChunksRef.current = [];

        try {
          stream.getTracks().forEach((track) => track.stop());
        } catch {}
        mediaStreamRef.current = null;

        if (wasCancelled || chunks.length === 0) {
          return;
        }

        const audioBlob = new Blob(chunks, { type: finalMime });
        if (audioBlob.size < 200) {
          setMicFeedback({ type: 'info', text: 'زمان ضبط ویس خیلی کوتاه بود. لطفاً دوباره امتحان کنید.' });
          return;
        }

        const reader = new FileReader();
        reader.onloadend = async () => {
          const base64Audio = reader.result as string;
          if (!base64Audio) return;
          setIsSending(true);
          try {
            await sendChatMessage({
              channelId: targetChannelId,
              senderName: currentUser?.name || currentUser?.username || 'پرسنل',
              senderId: currentUser?.id,
              senderUsername: currentUser?.username,
              senderRole: currentUser?.role,
              recipientId: targetRecipientId,
              recipientName: targetRecipientName,
              content: '',
              voiceNote: {
                dataUrl: base64Audio,
                durationSeconds: durationSec,
                mimeType: finalMime
              }
            });
          } catch (err) {
            console.error('Failed to send voice note:', err);
            setMicFeedback({ type: 'error', text: 'خطا در ارسال پیام صوتی.' });
          } finally {
            setIsSending(false);
          }
        };
        reader.readAsDataURL(audioBlob);
      };

      recordingStartRef.current = Date.now();
      setRecordingSeconds(0);
      mediaRecorder.start(250);
      setIsRecording(true);

      if (recordingTimerRef.current) clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = setInterval(() => {
        setRecordingSeconds(Math.floor((Date.now() - recordingStartRef.current) / 1000));
      }, 500);
    } catch (err: any) {
      console.error('Microphone access error:', err);
      const errName = String(err?.name || '');
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        setMicFeedback({
          type: 'error',
          text: 'دسترسی میکروفون رد شد. برای ارسال ویس، از تنظیمات مرورگر (آیکون قفل کنار آدرس) دسترسی Microphone را فعال کرده و مجدد روی آیکون میکروفون بزنید.'
        });
      } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
        setMicFeedback({
          type: 'error',
          text: 'میکروفونی روی این دستگاه شناسایی نشد.'
        });
      } else if (errName === 'NotReadableError') {
        setMicFeedback({
          type: 'error',
          text: 'میکروفون در حال استفاده توسط برنامه دیگری است.'
        });
      } else {
        setMicFeedback({
          type: 'error',
          text: 'دسترسی به میکروفون امکان‌پذیر نشد. لطفاً دسترسی میکروفون مرورگر را بررسی کنید.'
        });
      }
    } finally {
      setIsRequestingMic(false);
    }
  };

  const stopRecording = () => {
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    isCancellingRef.current = false;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
    setIsRecording(false);
  };

  const cancelRecording = () => {
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    isCancellingRef.current = true;
    audioChunksRef.current = [];
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    } else if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
    setIsRecording(false);
    setRecordingSeconds(0);
  };

  // Audio Playback
  const togglePlayAudio = (msgId: number, dataUrl: string) => {
    if (playingAudioId === msgId) {
      if (audioElementsRef.current[msgId]) {
        audioElementsRef.current[msgId].pause();
      }
      setPlayingAudioId(null);
    } else {
      if (playingAudioId && audioElementsRef.current[playingAudioId]) {
        audioElementsRef.current[playingAudioId].pause();
      }

      if (!audioElementsRef.current[msgId]) {
        const audio = new Audio(dataUrl);
        audio.onended = () => setPlayingAudioId(null);
        audio.onerror = () => {
          setPlayingAudioId(null);
          setMicFeedback({ type: 'error', text: 'پخش این پیام صوتی روی این مرورگر با خطا مواجه شد.' });
        };
        audioElementsRef.current[msgId] = audio;
      }

      audioElementsRef.current[msgId].play().catch(() => {
        setPlayingAudioId(null);
      });
      setPlayingAudioId(msgId);
    }
  };

  // Handle File Upload (auto-compress images to keep DB compact)
  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    Array.from(files).forEach(async (file: File) => {
      const isImg = file.type.startsWith('image/');
      if (isImg) {
        try {
          const compressedUrl = await compressImageFile(file, { maxSize: 720, quality: 0.65 });
          const newAttachment: ChatAttachment = {
            id: 'att-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
            name: file.name,
            type: 'image',
            dataUrl: compressedUrl,
            size: Math.round((compressedUrl.length * 3) / 4)
          };
          setPendingAttachments((prev) => [...prev, newAttachment]);
          return;
        } catch {}
      }

      const reader = new FileReader();
      reader.onloadend = () => {
        const newAttachment: ChatAttachment = {
          id: 'att-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
          name: file.name,
          type: isImg ? 'image' : 'file',
          dataUrl: reader.result as string,
          size: file.size
        };
        setPendingAttachments((prev) => [...prev, newAttachment]);
      };
      reader.readAsDataURL(file);
    });

    e.target.value = '';
  };

  // Generate and Send Live Reports directly to active Channel or DM
  const handleSendReport = async (reportType: 'sales_summary' | 'daily_z' | 'low_stock' | 'cash_drawer') => {
    setShowReportPicker(false);
    setIsSending(true);

    try {
      let title = '';
      let metrics: { label: string; value: string; color?: string }[] = [];
      let summaryText = '';

      if (reportType === 'sales_summary') {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const todayOrders = await db.orders.where('createdAt').aboveOrEqual(today).toArray();
        const paidOrders = todayOrders.filter((o) => o.status === 'paid');
        const totalSales = paidOrders.reduce((sum, o) => sum + posToAccountingAmount(o.total, o.currencyUnit), 0);
        const totalItemsCount = paidOrders.reduce((sum, o) => sum + o.items.reduce((acc, i) => acc + i.quantity, 0), 0);

        title = 'خلاصه فروش امروز (زنده)';
        metrics = [
          { label: 'مجموع فروش نقدی و کارت', value: formatCurrency(totalSales), color: 'text-[#34C759]' },
          { label: 'تعداد فاکتورهای تسویه', value: `${paidOrders.length} فاکتور` },
          { label: 'تعداد اقلام ثبت‌شده', value: `${totalItemsCount} پرس` },
        ];
        summaryText = `گزارش لحظه‌ای صندوق تا ساعت ${formatJalali(new Date(), 'HH:mm')}، مجموع فروش: ${formatCurrency(totalSales)}`;
      } else if (reportType === 'daily_z') {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const ordersToday = await db.orders.where('createdAt').aboveOrEqual(today).toArray();
        const paidOrders = ordersToday.filter((o) => o.status === 'paid');
        const totalSales = paidOrders.reduce((sum, o) => sum + posToAccountingAmount(o.total, o.currencyUnit), 0);
        const totalDiscounts = paidOrders.reduce((sum, o) => {
          const accSub = posToAccountingAmount(o.subtotal, o.currencyUnit);
          const discountAmt = o.discountType === 'percent'
            ? Math.round((accSub * (o.discountValue || 0)) / 100)
            : o.discountType === 'amount'
              ? posToAccountingAmount(o.discountValue || 0, o.currencyUnit)
              : 0;
          return sum + discountAmt;
        }, 0);
        const totalTax = paidOrders.reduce((sum, o) => sum + posToAccountingAmount(o.taxAmount || 0, o.currencyUnit), 0);

        title = 'گزارش بستن روزانه صندوق (Z Report)';
        metrics = [
          { label: 'فروش ناخالص', value: formatCurrency(totalSales + totalDiscounts) },
          { label: 'مجموع تخفیف‌ها', value: formatCurrency(totalDiscounts), color: 'text-[#FF9500]' },
          { label: 'مالیات بر ارزش افزوده', value: formatCurrency(totalTax) },
          { label: 'فروش خالص قابل واریز', value: formatCurrency(totalSales), color: 'text-[#34C759]' },
        ];
        summaryText = `استخراج شده توسط ${currentUser?.name || 'مدیر سیستم'} در تاریخ ${formatJalali(new Date(), 'yyyy/MM/dd HH:mm')}`;
      } else if (reportType === 'low_stock') {
        const materials = await db.rawMaterials.toArray();
        const stocks = await db.warehouseStocks.toArray();
        const lowItems = materials
          .filter((m) => {
            const qty = stocks.filter((s) => s.materialId === m.id).reduce((acc, s) => acc + s.quantity, 0);
            return qty <= (m.minStockAlert || 10);
          })
          .map((m) => {
            const qty = stocks.filter((s) => s.materialId === m.id).reduce((acc, s) => acc + s.quantity, 0);
            return { ...m, currentStock: qty };
          });

        title = 'هشدار مواد اولیه رو به اتمام (کسری موجودی انبار)';
        metrics = [
          { label: 'اقلام نیازمند سفارش', value: `${lowItems.length} قلم کالا`, color: 'text-[#FF3B30]' },
        ];
        summaryText =
          lowItems
            .slice(0, 5)
            .map((m) => `• ${m.name}: موجودی ${m.currentStock} ${m.unit} (حداقل: ${m.minStockAlert})`)
            .join('\n') || 'تمامی اقلام موجودی کافی دارند.';
      } else {
        title = 'وضعیت موجودی صندوق فروشگاه';
        metrics = [{ label: 'زمان استخراج', value: formatJalali(new Date(), 'HH:mm') }];
        summaryText = 'اطلاعات زنده گردش وجوه نقد پایانه فروشگاهی آرکا';
      }

      const reportAttachment: ChatAttachment = {
        id: 'rep-' + Date.now(),
        name: title,
        type: 'report',
        reportData: {
          reportType,
          title,
          metrics,
          summaryText
        }
      };

      await sendChatMessage({
        channelId: selectedChannel,
        senderName: currentUser?.name || currentUser?.username || 'پرسنل',
        senderId: currentUser?.id,
        senderUsername: currentUser?.username,
        senderRole: currentUser?.role,
        recipientId: activeDirectUser?.id,
        recipientName: activeDirectUser ? (activeDirectUser.name || activeDirectUser.username) : undefined,
        content: `گزارش سیستمی: ${title}`,
        attachments: [reportAttachment]
      });
    } catch (e) {
      console.error('Error generating report:', e);
    } finally {
      setIsSending(false);
    }
  };

  // Send Text Message
  const handleSendMessage = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if ((!inputText.trim() && pendingAttachments.length === 0) || isSending) return;

    setIsSending(true);
    try {
      await sendChatMessage({
        channelId: selectedChannel,
        senderName: currentUser?.name || currentUser?.username || 'پرسنل',
        senderId: currentUser?.id,
        senderUsername: currentUser?.username,
        senderRole: currentUser?.role,
        recipientId: activeDirectUser?.id,
        recipientName: activeDirectUser ? (activeDirectUser.name || activeDirectUser.username) : undefined,
        content: inputText.trim(),
        attachments: pendingAttachments.length > 0 ? pendingAttachments : undefined
      });

      setInputText('');
      setPendingAttachments([]);
    } catch (err) {
      console.error('Failed to send chat message:', err);
    } finally {
      setIsSending(false);
    }
  };

  const formatDuration = (sec: number) => {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${m}:${String(rem).padStart(2, '0')}`;
  };

  const totalDmUnread = useMemo(() => {
    if (currentUser?.id === undefined) return 0;
    return otherActiveUsers.reduce((acc, u) => {
      if (u.id === undefined) return acc;
      const dmId = buildDirectChannelId(currentUser.id!, u.id);
      return acc + (unreadByChannel[dmId] || 0);
    }, 0);
  }, [otherActiveUsers, unreadByChannel, currentUser?.id]);

  const totalChannelUnread = useMemo(() => {
    return CHANNELS.reduce((acc, ch) => acc + (unreadByChannel[ch.id] || 0), 0);
  }, [unreadByChannel]);

  return (
    <div className="flex-1 min-w-0 min-h-0 flex flex-col md:flex-row h-full bg-[#F5F5F7] overflow-hidden font-sans" dir="rtl">

      {/* Channels & Users Sidebar (Desktop) */}
      <aside className="hidden md:flex md:w-72 bg-white/90 backdrop-blur-xl border-l border-black/[0.06] flex-col shrink-0 h-full overflow-hidden">
        <div className="p-4 border-b border-black/[0.05] shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-tr from-[#007AFF] to-[#5856D6] text-white flex items-center justify-center shadow-xs shrink-0">
              <MessageSquare size={18} />
            </div>
            <div className="min-w-0">
              <h2 className="font-bold text-sm text-neutral-900 tracking-tight truncate">گفتگوی پرسنل</h2>
              <span className="text-[11px] text-neutral-500 font-normal block truncate">کانال‌ها و پیام مستقیم کاربران</span>
            </div>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-4 scrollbar-none">
          {/* Defined Users Direct Chat List */}
          <div>
            <div className="px-2 pb-1.5 flex items-center justify-between">
              <span className="text-[11px] font-bold text-slate-500">کاربران سیستم ({otherActiveUsers.length})</span>
              {totalDmUnread > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-[#007AFF] text-white text-[10px] font-bold tabular-nums">
                  {totalDmUnread}
                </span>
              )}
            </div>

            {otherActiveUsers.length >= 4 && (
              <div className="relative mb-2 px-1">
                <Search size={13} className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                <input
                  type="text"
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  placeholder="جستجوی نام یا سمت..."
                  className="w-full pr-8 pl-2.5 py-1.5 rounded-xl bg-slate-100 text-xs text-slate-800 placeholder:text-slate-400 outline-none focus:bg-white focus:ring-2 focus:ring-[#007AFF]/20 border border-transparent focus:border-[#007AFF]/40"
                />
              </div>
            )}

            {filteredUsers.length > 0 ? (
              <div className="space-y-1">
                {filteredUsers.map((u) => {
                  const dmId = currentUser?.id !== undefined && u.id !== undefined ? buildDirectChannelId(currentUser.id, u.id) : '';
                  const isSelected = Boolean(dmId && selectedChannel === dmId);
                  const unread = dmId ? unreadByChannel[dmId] || 0 : 0;
                  const lastMsg = dmId ? lastMessageByChannel[dmId] : undefined;
                  const roleLabel = SHORT_ROLE_LABELS[u.role] || 'پرسنل';
                  const avatarCls = ROLE_AVATAR_STYLES[u.role] || 'bg-slate-100 text-slate-700';

                  return (
                    <button
                      key={u.id}
                      type="button"
                      onClick={() => selectDirectUser(u)}
                      className={`w-full flex items-center gap-2.5 p-2.5 rounded-2xl text-right transition-all duration-150 cursor-pointer active:scale-[0.98] ${
                        isSelected
                          ? 'bg-[#007AFF] text-white shadow-[0_2px_8px_rgba(0,122,255,0.25)]'
                          : 'text-slate-800 hover:bg-slate-100/90'
                      }`}
                    >
                      <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 font-bold text-xs ${isSelected ? 'bg-white/20 text-white' : avatarCls}`}>
                        {(u.name || u.username || 'ک').charAt(0)}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className={`text-xs truncate ${isSelected ? 'font-bold text-white' : 'font-semibold text-slate-900'}`}>
                            {u.name || u.username}
                          </span>
                          <span className={`text-[10px] px-1.5 py-0.5 rounded-md shrink-0 font-semibold ${
                            isSelected ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600'
                          }`}>
                            {roleLabel}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-1 mt-0.5">
                          <span className={`text-[10px] truncate ${isSelected ? 'text-white/80' : 'text-slate-400'}`}>
                            {lastMsg?.text || `@${u.username}`}
                          </span>
                          {unread > 0 && !isSelected && (
                            <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-[#007AFF] text-white text-[10px] font-bold flex items-center justify-center shrink-0 tabular-nums">
                              {unread}
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200/70 text-[11px] text-slate-500">
                {otherActiveUsers.length === 0
                  ? 'کاربر فعال دیگری در بخش «کاربران» تعریف نشده است.'
                  : 'کاربری با این مشخصات یافت نشد.'}
              </div>
            )}
          </div>

          {/* Group Channels List */}
          <div className="pt-2 border-t border-black/[0.05]">
            <div className="px-2 pb-1.5 flex items-center justify-between">
              <span className="text-[11px] font-bold text-slate-500">کانال‌های گروهی</span>
              {totalChannelUnread > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-slate-800 text-white text-[10px] font-bold tabular-nums">
                  {totalChannelUnread}
                </span>
              )}
            </div>
            <div className="space-y-1">
              {CHANNELS.map((ch) => {
                const Icon = ch.icon;
                const isSelected = ch.id === selectedChannel;
                const unread = unreadByChannel[ch.id] || 0;
                return (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => setSelectedChannel(ch.id)}
                    className={`w-full flex items-center gap-2.5 p-2.5 rounded-2xl text-right transition-all duration-150 cursor-pointer active:scale-[0.98] ${
                      isSelected
                        ? 'bg-[#007AFF] text-white font-semibold shadow-[0_2px_8px_rgba(0,122,255,0.25)]'
                        : 'text-neutral-700 hover:bg-black/[0.04] font-medium'
                    }`}
                  >
                    <div className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${isSelected ? 'bg-white/20 text-white' : ch.color}`}>
                      <Icon size={15} />
                    </div>
                    <span className="text-xs truncate flex-1">{ch.name}</span>
                    {unread > 0 && !isSelected && (
                      <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-[#007AFF] text-white text-[10px] font-bold flex items-center justify-center shrink-0 tabular-nums">
                        {unread}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Current User Footer */}
        <div className="p-3 bg-neutral-50/80 border-t border-black/[0.05] flex items-center gap-2.5 shrink-0">
          <div className="w-8 h-8 rounded-full bg-gradient-to-tr from-[#007AFF] to-[#5856D6] text-white font-semibold text-xs flex items-center justify-center shadow-2xs shrink-0">
            {(currentUser?.name || currentUser?.username || 'ک').charAt(0)}
          </div>
          <div className="flex-1 min-w-0">
            <span className="text-xs font-semibold text-neutral-900 truncate block">
              {currentUser?.name || currentUser?.username}
            </span>
            <span className="text-[10px] text-slate-500 font-medium truncate block">
              {currentUser?.role ? SHORT_ROLE_LABELS[currentUser.role] : 'کاربر'} • آنلاین
            </span>
          </div>
        </div>
      </aside>

      {/* Main Chat Conversation View */}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col h-full bg-[#F5F5F7] overflow-hidden">

        {/* Mobile Compact Users & Channels Switcher */}
        <div className="flex md:hidden flex-col bg-white/95 backdrop-blur-xl border-b border-black/[0.06] shrink-0">
          {/* Segmented Mode Switch: Users vs Channels */}
          <div className="flex items-center gap-1.5 px-2.5 pt-2 pb-1.5">
            <button
              type="button"
              onClick={() => setMobileListTab('users')}
              className={`flex-1 min-h-[32px] px-2.5 py-1 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                mobileListTab === 'users'
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'bg-slate-100 text-slate-600'
              }`}
            >
              <UserCheck size={13} />
              <span>کاربران ({otherActiveUsers.length})</span>
              {totalDmUnread > 0 && (
                <span className="min-w-[16px] h-[16px] px-1 rounded-full bg-[#FF3B30] text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
                  {totalDmUnread}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setMobileListTab('channels')}
              className={`flex-1 min-h-[32px] px-2.5 py-1 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                mobileListTab === 'channels'
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'bg-slate-100 text-slate-600'
              }`}
            >
              <Users size={13} />
              <span>کانال‌های گروهی</span>
              {totalChannelUnread > 0 && (
                <span className="min-w-[16px] h-[16px] px-1 rounded-full bg-[#007AFF] text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
                  {totalChannelUnread}
                </span>
              )}
            </button>
          </div>

          {/* Horizontal Scrollable Chips for Selected Mode */}
          <div className="flex items-center gap-1.5 px-2.5 pb-2 overflow-x-auto scrollbar-none">
            {mobileListTab === 'users' ? (
              otherActiveUsers.length > 0 ? (
                otherActiveUsers.map((u) => {
                  const dmId = currentUser?.id !== undefined && u.id !== undefined ? buildDirectChannelId(currentUser.id, u.id) : '';
                  const isSelected = Boolean(dmId && selectedChannel === dmId);
                  const unread = dmId ? unreadByChannel[dmId] || 0 : 0;
                  const roleLabel = SHORT_ROLE_LABELS[u.role] || 'پرسنل';
                  return (
                    <button
                      key={u.id}
                      type="button"
                      onClick={() => selectDirectUser(u)}
                      className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs whitespace-nowrap transition-all cursor-pointer shrink-0 active:scale-95 border ${
                        isSelected
                          ? 'bg-[#007AFF] text-white border-[#007AFF] shadow-xs font-bold'
                          : 'bg-slate-50 text-slate-800 border-slate-200/80 font-semibold'
                      }`}
                    >
                      <span className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0 ${
                        isSelected ? 'bg-white/25 text-white' : 'bg-[#007AFF]/12 text-[#007AFF]'
                      }`}>
                        {(u.name || u.username || 'ک').charAt(0)}
                      </span>
                      <span>{u.name || u.username}</span>
                      <span className={`text-[10px] px-1.5 py-0.5 rounded-md ${
                        isSelected ? 'bg-white/20 text-white' : 'bg-slate-200/70 text-slate-600'
                      }`}>
                        {roleLabel}
                      </span>
                      {unread > 0 && !isSelected && (
                        <span className="min-w-[16px] h-[16px] px-1 rounded-full bg-[#FF3B30] text-white text-[9px] font-bold flex items-center justify-center tabular-nums">
                          {unread}
                        </span>
                      )}
                    </button>
                  );
                })
              ) : (
                <span className="text-[11px] text-slate-500 py-1 px-1">
                  کاربر دیگری تعریف نشده است؛ از کانال‌های گروهی استفاده کنید.
                </span>
              )
            ) : (
              CHANNELS.map((ch) => {
                const Icon = ch.icon;
                const isSelected = ch.id === selectedChannel;
                const unread = unreadByChannel[ch.id] || 0;
                return (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => setSelectedChannel(ch.id)}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition-all cursor-pointer shrink-0 active:scale-95 ${
                      isSelected
                        ? 'bg-[#007AFF] text-white shadow-xs'
                        : 'bg-black/[0.04] text-neutral-700 hover:bg-black/[0.07]'
                    }`}
                  >
                    <Icon size={13} />
                    <span>{ch.name}</span>
                    {unread > 0 && !isSelected && (
                      <span className="min-w-[16px] h-[16px] px-1 rounded-full bg-[#FF3B30] text-white text-[9px] font-bold flex items-center justify-center tabular-nums">
                        {unread}
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Chat Header */}
        <header className="bg-white/90 backdrop-blur-xl border-b border-black/[0.06] px-3 sm:px-5 py-2 sm:py-2.5 flex items-center justify-between gap-2 shrink-0 shadow-2xs min-w-0">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <div className={`w-8 h-8 sm:w-9 sm:h-9 rounded-xl sm:rounded-2xl flex items-center justify-center shrink-0 font-bold text-xs ${currentChannelInfo.color}`}>
              {currentChannelInfo.isDirect ? (
                currentChannelInfo.name.charAt(0)
              ) : (
                <currentChannelInfo.icon size={16} />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <h2 className="text-sm font-bold text-neutral-900 tracking-tight truncate">
                  {currentChannelInfo.name}
                </h2>
                {currentChannelInfo.isDirect && currentChannelInfo.role && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-600 text-[10px] font-bold shrink-0">
                    <Lock size={9} />
                    {SHORT_ROLE_LABELS[currentChannelInfo.role]}
                  </span>
                )}
              </div>
              <span className="hidden sm:block text-[11px] text-neutral-500 font-normal truncate">
                {currentChannelInfo.subtitle}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {/* Push Notification Permission Button */}
            <button
              type="button"
              onClick={handleEnablePushNotifications}
              className={`px-2.5 py-1.5 min-h-[34px] rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer active:scale-95 whitespace-nowrap shrink-0 border ${
                pushPerm === 'granted'
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                  : 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100'
              }`}
              title={pushPerm === 'granted' ? 'پوش نوتیفیکیشن فعال است (کلیک برای تست)' : 'دریافت دسترسی و فعال‌سازی پوش نوتیفیکیشن'}
            >
              {pushPerm === 'granted' ? <BellRing size={14} className="shrink-0" /> : <Bell size={14} className="shrink-0" />}
              <span className="hidden sm:inline">
                {pushPerm === 'granted' ? 'نوتیف فعال' : 'فعال‌سازی نوتیف'}
              </span>
            </button>

            {/* Quick Action: Send Live Report Button */}
            <div className="relative shrink-0">
              <button
                type="button"
                onClick={() => setShowReportPicker(!showReportPicker)}
                className="px-2.5 sm:px-3 py-1.5 min-h-[34px] rounded-xl bg-[#5856D6]/10 hover:bg-[#5856D6]/20 text-[#5856D6] text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer active:scale-95 whitespace-nowrap shrink-0"
              >
                <BarChart3 size={14} className="shrink-0" />
                <span className="sm:hidden">گزارش</span>
                <span className="hidden sm:inline">ارسال گزارش</span>
              </button>

              {showReportPicker && (
                <div className="absolute left-0 top-full mt-2 w-64 sm:w-72 max-w-[calc(100vw-24px)] bg-white/95 backdrop-blur-2xl rounded-2xl shadow-2xl border border-black/[0.08] p-1.5 z-30 space-y-0.5 animate-in fade-in">
                  <div className="px-3 py-1.5 text-[10px] font-semibold text-neutral-400">
                    انتخاب نوع گزارش سیستمی:
                  </div>
                  <button
                    type="button"
                    onClick={() => handleSendReport('sales_summary')}
                    className="w-full text-right p-2.5 rounded-xl hover:bg-black/[0.04] text-xs font-semibold text-neutral-800 flex items-center gap-2 cursor-pointer transition-colors"
                  >
                    <TrendingUp size={15} className="text-[#34C759]" />
                    <span>خلاصه فروش امروز</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSendReport('daily_z')}
                    className="w-full text-right p-2.5 rounded-xl hover:bg-black/[0.04] text-xs font-semibold text-neutral-800 flex items-center gap-2 cursor-pointer transition-colors"
                  >
                    <BarChart3 size={15} className="text-[#007AFF]" />
                    <span>گزارش بستن صندوق روزانه (Z)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSendReport('low_stock')}
                    className="w-full text-right p-2.5 rounded-xl hover:bg-black/[0.04] text-xs font-semibold text-neutral-800 flex items-center gap-2 cursor-pointer transition-colors"
                  >
                    <AlertCircle size={15} className="text-[#FF3B30]" />
                    <span>کسری مواد اولیه و انبار</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSendReport('cash_drawer')}
                    className="w-full text-right p-2.5 rounded-xl hover:bg-black/[0.04] text-xs font-semibold text-neutral-800 flex items-center gap-2 cursor-pointer transition-colors"
                  >
                    <ShoppingBag size={15} className="text-[#5856D6]" />
                    <span>وضعیت موجودی دخل صندوق</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Inline Push / Mic Feedback Banners */}
        {pushFeedback && (
          <div className="mx-3 mt-2 px-3 py-2 rounded-xl bg-blue-50 border border-blue-200 text-blue-900 text-xs flex items-center justify-between gap-2 shrink-0">
            <span className="leading-relaxed font-medium">{pushFeedback}</span>
            <button
              type="button"
              onClick={() => setPushFeedback(null)}
              className="p-1 rounded-lg hover:bg-blue-100 text-blue-700 shrink-0 cursor-pointer"
              aria-label="بستن"
            >
              <X size={14} />
            </button>
          </div>
        )}

        {/* Message Stream */}
        <div ref={messageListRef} className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden p-3 sm:p-5 space-y-3 scrollbar-none">
          {messages && messages.length > 0 ? (
            messages.map((msg) => {
              const isMine = isChatMessageFromUser(msg, currentUser);
              const timeStr = msg.createdAt ? formatJalali(new Date(msg.createdAt), 'HH:mm') : '';

              return (
                <div
                  key={msg.id}
                  className={`flex flex-col ${isMine ? 'items-start' : 'items-end'} max-w-full`}
                >
                  {/* Sender Header */}
                  <div className="flex items-center gap-1.5 mb-1 px-1">
                    <span className="text-[11px] font-semibold text-neutral-700">{msg.senderName}</span>
                    {msg.senderRole && (
                      <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-black/[0.05] text-neutral-600 font-medium">
                        {SHORT_ROLE_LABELS[msg.senderRole] || 'پرسنل'}
                      </span>
                    )}
                    <span className="text-[10px] text-neutral-400 font-mono mr-1">{timeStr}</span>
                  </div>

                  {/* Message Bubble */}
                  <div className={`p-3 px-3.5 rounded-2xl max-w-[88%] sm:max-w-lg break-words shadow-[0_1px_4px_rgba(0,0,0,0.02)] space-y-2 ${
                    isMine
                      ? 'bg-[#007AFF] text-white rounded-tr-xs shadow-[0_2px_8px_rgba(0,122,255,0.2)]'
                      : msg.isSystemEvent
                        ? 'bg-neutral-900 text-white rounded-tl-xs'
                        : 'bg-white border border-black/[0.06] text-neutral-900 rounded-tl-xs'
                  }`}>

                    {/* Text content */}
                    {msg.content && (
                      <p className="text-xs leading-relaxed whitespace-pre-wrap select-text font-medium">
                        {msg.content}
                      </p>
                    )}

                    {/* Voice Note Player */}
                    {msg.voiceNote && (
                      <div className={`flex items-center gap-3 p-2 rounded-xl min-w-[200px] ${isMine ? 'bg-white/15' : 'bg-black/[0.04]'}`}>
                        <button
                          type="button"
                          onClick={() => msg.id && msg.voiceNote && togglePlayAudio(msg.id, msg.voiceNote.dataUrl)}
                          className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 cursor-pointer transition-all active:scale-90 ${
                            isMine ? 'bg-white text-[#007AFF]' : 'bg-[#007AFF] text-white'
                          }`}
                          aria-label={playingAudioId === msg.id ? 'توقف پخش' : 'پخش ویس'}
                        >
                          {playingAudioId === msg.id ? <Pause size={15} /> : <Play size={15} className="mr-0.5" />}
                        </button>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between text-[10px] font-mono mb-1.5 gap-2">
                            <span className="flex items-center gap-1 font-sans font-semibold">
                              <Volume2 size={12} />
                              <span>پیام صوتی</span>
                            </span>
                            <span className="tabular-nums">{formatDuration(msg.voiceNote.durationSeconds)}</span>
                          </div>
                          <div className={`h-1.5 rounded-full overflow-hidden ${isMine ? 'bg-white/30' : 'bg-black/[0.08]'}`}>
                            <div className={`h-full transition-all ${isMine ? 'bg-white' : 'bg-[#007AFF]'} ${playingAudioId === msg.id ? 'animate-pulse w-full' : 'w-1/3'}`} />
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Attachments */}
                    {msg.attachments && msg.attachments.length > 0 && (
                      <div className="space-y-2 pt-1">
                        {msg.attachments.map((att) => {
                          if (att.type === 'image' && att.dataUrl) {
                            return (
                              <div key={att.id} className="rounded-xl overflow-hidden border border-black/10">
                                <img src={att.dataUrl} alt={att.name} className="max-h-60 w-auto rounded-lg object-contain" />
                                <span className="text-[10px] block mt-1 opacity-80">{att.name}</span>
                              </div>
                            );
                          }

                          if (att.type === 'report' && att.reportData) {
                            return (
                              <div key={att.id} className="bg-white text-neutral-900 rounded-2xl p-3.5 border border-black/[0.08] shadow-sm space-y-2" dir="rtl">
                                <div className="flex items-center justify-between border-b border-black/[0.04] pb-1.5">
                                  <div className="flex items-center gap-1.5 text-xs font-bold text-neutral-900">
                                    <BarChart3 size={14} className="text-[#007AFF]" />
                                    <span>{att.reportData.title}</span>
                                  </div>
                                  <span className="text-[9px] bg-[#007AFF]/10 text-[#007AFF] px-2 py-0.5 rounded-full font-bold">
                                    سیستمی
                                  </span>
                                </div>

                                <div className="grid grid-cols-2 gap-2 text-xs">
                                  {att.reportData.metrics.map((m, idx) => (
                                    <div key={idx} className="bg-black/[0.02] p-2 rounded-xl border border-black/[0.04]">
                                      <span className="text-[10px] text-neutral-500 block">{m.label}</span>
                                      <span className={`font-bold mt-0.5 block font-mono ${m.color || 'text-neutral-900'}`}>{m.value}</span>
                                    </div>
                                  ))}
                                </div>

                                {att.reportData.summaryText && (
                                  <p className="text-[11px] text-neutral-600 leading-normal bg-black/[0.02] p-2 rounded-xl whitespace-pre-line border border-black/[0.04] font-normal">
                                    {att.reportData.summaryText}
                                  </p>
                                )}
                              </div>
                            );
                          }

                          return (
                            <div key={att.id} className={`flex items-center justify-between p-2.5 rounded-xl ${isMine ? 'bg-white/15' : 'bg-black/[0.04]'}`}>
                              <div className="flex items-center gap-2 min-w-0">
                                <FileText size={16} />
                                <span className="text-xs truncate">{att.name}</span>
                              </div>
                              {att.dataUrl && (
                                <a
                                  href={att.dataUrl}
                                  download={att.name}
                                  className={`p-1.5 rounded-lg cursor-pointer ${isMine ? 'hover:bg-white/20' : 'hover:bg-black/[0.06]'}`}
                                  title="دانلود فایل"
                                >
                                  <Download size={13} />
                                </a>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          ) : (
            <div className="flex-1 min-h-[240px] h-full flex flex-col items-center justify-center text-center p-6 text-neutral-400">
              <div className="w-14 h-14 rounded-3xl bg-black/[0.03] flex items-center justify-center text-[#007AFF] mb-3">
                <MessageSquare size={24} className="opacity-70" />
              </div>
              <p className="text-xs sm:text-sm font-semibold text-neutral-700">
                {currentChannelInfo.isDirect
                  ? `شروع گفتگوی مستقیم با ${currentChannelInfo.name}`
                  : `هیچ پیامی در کانال «${currentChannelInfo.name}» وجود ندارد`}
              </p>
              <span className="text-[11px] text-neutral-400 mt-1 max-w-xs font-normal">
                {currentChannelInfo.isDirect
                  ? 'پیام‌ها، ویس‌ها و فایل‌های این بخش فقط بین شما و این کاربر ردوبدل می‌شود.'
                  : 'می‌توانید متن، ویس صوتی، فایل یا گزارش زنده برای همکاران این بخش ارسال کنید.'}
              </span>
            </div>
          )}
        </div>

        {/* Microphone Permission / Error Inline Notice */}
        {micFeedback && (
          <div className={`mx-2 sm:mx-3 mb-2 px-3 py-2 rounded-xl border text-xs flex items-center justify-between gap-2 shrink-0 ${
            micFeedback.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-800'
              : 'bg-amber-50 border-amber-200 text-amber-900'
          }`}>
            <span className="leading-relaxed font-medium">{micFeedback.text}</span>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={startRecording}
                className="px-2 py-1 rounded-lg bg-white border border-current/20 text-[11px] font-bold cursor-pointer active:scale-95"
              >
                تلاش مجدد
              </button>
              <button
                type="button"
                onClick={() => setMicFeedback(null)}
                className="p-1 rounded-lg hover:bg-black/5 cursor-pointer"
                aria-label="بستن"
              >
                <X size={14} />
              </button>
            </div>
          </div>
        )}

        {/* Pending Attachments Strip */}
        {pendingAttachments.length > 0 && (
          <div className="bg-white/90 backdrop-blur-md border-t border-black/[0.06] px-3 py-2 flex items-center gap-2 overflow-x-auto shrink-0 scrollbar-none">
            <span className="text-[11px] font-semibold text-neutral-500 shrink-0">پیوست‌ها:</span>
            {pendingAttachments.map((att) => (
              <div key={att.id} className="flex items-center gap-1.5 bg-[#007AFF]/10 border border-[#007AFF]/20 text-[#007AFF] px-2.5 py-1 rounded-xl text-xs shrink-0">
                <Paperclip size={12} />
                <span className="truncate max-w-[120px] font-mono text-[11px]">{att.name}</span>
                <button
                  type="button"
                  onClick={() => setPendingAttachments((prev) => prev.filter((p) => p.id !== att.id))}
                  className="text-[#FF3B30] hover:text-[#d32f2f] ml-1 cursor-pointer font-bold"
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Input Bar */}
        <footer className="bg-white/95 backdrop-blur-xl border-t border-black/[0.06] px-2 sm:px-3 py-2 sm:py-2.5 shrink-0 shadow-[0_-2px_8px_rgba(0,0,0,0.02)] z-10 w-full max-w-full overflow-hidden">
          {isRecording ? (
            <div className="flex items-center justify-between gap-2 bg-[#FF3B30]/10 border border-[#FF3B30]/20 p-2 rounded-2xl min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <div className="w-3 h-3 rounded-full bg-[#FF3B30] animate-ping shrink-0" />
                <span className="text-xs font-bold text-[#FF3B30] font-mono truncate tabular-nums">
                  در حال ضبط صدا... ({formatDuration(recordingSeconds)})
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={cancelRecording}
                  className="px-2.5 py-1.5 rounded-xl bg-white text-neutral-700 text-xs font-semibold hover:bg-neutral-100 cursor-pointer active:scale-95 transition-all"
                >
                  لغو
                </button>
                <button
                  type="button"
                  onClick={stopRecording}
                  className="px-3 py-1.5 rounded-xl bg-[#FF3B30] text-white text-xs font-semibold flex items-center gap-1 cursor-pointer active:scale-95 transition-all shadow-xs"
                >
                  <Send size={12} />
                  <span>ارسال ویس</span>
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSendMessage} className="flex items-center gap-1.5 sm:gap-2 w-full min-w-0">
              <input
                type="file"
                ref={fileInputRef}
                onChange={handleFileUpload}
                className="hidden"
                multiple
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="w-9 h-9 flex items-center justify-center text-neutral-500 hover:text-[#007AFF] hover:bg-black/[0.04] rounded-xl transition-all cursor-pointer shrink-0 active:scale-90"
                title="پیوست فایل یا تصویر"
                aria-label="پیوست فایل"
              >
                <Paperclip size={18} />
              </button>

              <input
                type="text"
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                placeholder={
                  currentChannelInfo.isDirect
                    ? `پیام به ${currentChannelInfo.name}...`
                    : 'پیام خود را بنویسید...'
                }
                className="flex-1 min-w-0 px-3 sm:px-4 py-2 bg-black/[0.04] border border-black/[0.05] rounded-full text-sm sm:text-xs text-neutral-900 outline-none focus:bg-white focus:border-[#007AFF] focus:ring-2 focus:ring-[#007AFF]/20 transition-all"
              />

              <button
                type="button"
                onClick={startRecording}
                disabled={isRequestingMic}
                className={`w-9 h-9 flex items-center justify-center rounded-xl transition-all cursor-pointer shrink-0 active:scale-90 ${
                  isRequestingMic
                    ? 'bg-rose-50 text-[#FF3B30] animate-pulse'
                    : 'text-neutral-500 hover:text-[#FF3B30] hover:bg-black/[0.04]'
                }`}
                title="ضبط و ارسال پیام صوتی (ویس)"
                aria-label="ضبط پیام صوتی"
              >
                <Mic size={18} />
              </button>

              <button
                type="submit"
                disabled={(!inputText.trim() && pendingAttachments.length === 0) || isSending}
                className="w-9 h-9 rounded-full bg-[#007AFF] hover:bg-[#0062cc] disabled:bg-neutral-200 disabled:text-neutral-400 text-white flex items-center justify-center shadow-[0_2px_8px_rgba(0,122,255,0.25)] disabled:shadow-none transition-all cursor-pointer shrink-0 active:scale-90"
                aria-label="ارسال پیام"
              >
                {isSending ? <RefreshCw size={14} className="animate-spin" /> : <Send size={14} />}
              </button>
            </form>
          )}
        </footer>

      </div>

    </div>
  );
}
