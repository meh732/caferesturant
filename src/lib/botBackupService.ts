import { db, AppSettings } from './db';
import { exportPostgreSqlDump, formatCurrency } from './utils';
import { compressTextToGzipBytes, supportsNativeGzip, uint8ArrayToBase64 } from './dbCompression';
import { serverFetch, pushLocalDbToServer, pullServerDbIfNewer } from './serverSync';
import { format as formatJalali } from 'date-fns-jalali';

export interface BotDispatchResult {
  success: boolean;
  telegramSent: number;
  baleSent: number;
  errors: string[];
  timestamp: string;
}

// Helper to parse comma/space/newline separated chat IDs
export function parseChatIds(rawIds?: string): string[] {
  if (!rawIds) return [];
  return rawIds
    .split(/[\s,;\n]+/)
    .map(id => id.trim())
    .filter(id => id.length > 0);
}

export interface BotOperationResult {
  success: boolean;
  error?: string;
  botName?: string;
  username?: string;
}

// ------------------------------------------------------------------------------
// 1. TELEGRAM BOT SENDER & TESTER
// ------------------------------------------------------------------------------
export async function testTelegramBot(token: string): Promise<BotOperationResult> {
  const cleanToken = token.trim();
  if (!cleanToken) return { success: false, error: 'توکن ربات تلگرام خالی است.' };

  // 1. Try server proxy first (avoids browser CORS & uses server IP / Tauri Rust proxy)
  try {
    const res = await serverFetch('/api/bot/telegram/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: cleanToken })
    });
    if (res.ok) {
      const data = await res.json();
      if (data.ok) {
        return {
          success: true,
          botName: data.bot?.first_name || data.bot?.username || 'Telegram Bot',
          username: data.bot?.username
        };
      } else {
        return { success: false, error: data.error || 'توکن نامعتبر است.' };
      }
    }
  } catch (err) {}

  // 2. Direct fallback (e.g. desktop Tauri with VPN)
  try {
    const url = `https://api.telegram.org/bot${cleanToken}/getMe`;
    const res = await fetch(url);
    const data = await res.json();
    if (data.ok) {
      return {
        success: true,
        botName: data.result?.first_name || data.result?.username || 'Telegram Bot',
        username: data.result?.username
      };
    }
    return { success: false, error: data.description || 'احراز هویت تلگرام ناموفق بود.' };
  } catch (err: any) {
    return { success: false, error: 'عدم ارتباط با تلگرام. فیلترینگ یا قطعی اینترنت سرور.' };
  }
}

export async function sendTelegramMessage(token: string, chatId: string, text: string): Promise<BotOperationResult> {
  const cleanToken = token.trim();
  const cleanChatId = chatId.trim();
  if (!cleanToken || !cleanChatId) return { success: false, error: 'توکن یا چت‌آیدی خالی است.' };

  // 1. Try server-side proxy first (bypasses browser CORS & works on VPS / Windows Tauri)
  try {
    const proxyRes = await serverFetch('/api/bot/telegram/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: cleanToken, chatId: cleanChatId, text })
    });
    if (proxyRes.ok) {
      const data = await proxyRes.json();
      if (data.ok) return { success: true };
      return { success: false, error: data.error || 'خطا در ارسال پیام تلگرام' };
    }
  } catch (proxyErr) {}

  // 2. Direct fallback
  const url = `https://api.telegram.org/bot${cleanToken}/sendMessage`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: cleanChatId,
        text,
        parse_mode: 'HTML'
      })
    });
    const data = await res.json();
    if (data.ok === true) return { success: true };
    return { success: false, error: data.description || 'پاسخ ناموفق از تلگرام' };
  } catch (err: any) {
    return { success: false, error: err.message || 'خطای شبکه در ارتباط با تلگرام' };
  }
}

export async function sendTelegramDocument(
  token: string,
  chatId: string,
  fileContent: string | Uint8Array,
  fileName: string,
  caption: string
): Promise<BotOperationResult> {
  const cleanToken = token.trim();
  const cleanChatId = chatId.trim();
  if (!cleanToken || !cleanChatId) return { success: false, error: 'توکن یا چت‌آیدی خالی است.' };

  const isBinary = fileContent instanceof Uint8Array;

  // 1. Try server proxy first
  try {
    const proxyRes = await serverFetch('/api/bot/telegram/document', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        isBinary
          ? {
              token: cleanToken,
              chatId: cleanChatId,
              fileContentBase64: uint8ArrayToBase64(fileContent),
              fileName,
              caption
            }
          : {
              token: cleanToken,
              chatId: cleanChatId,
              fileContent,
              fileName,
              caption
            }
      )
    });
    if (proxyRes.ok) {
      const data = await proxyRes.json();
      if (data.ok) return { success: true };
      return { success: false, error: data.error || 'خطای سرور در آپلود فایل به تلگرام' };
    }
  } catch (proxyErr) {}

  // 2. Direct fallback
  try {
    const lower = fileName.toLowerCase();
    const mimeType = lower.endsWith('.gz')
      ? 'application/gzip'
      : lower.endsWith('.sql')
      ? 'application/sql;charset=utf-8'
      : 'application/octet-stream';
    const blobPart: BlobPart = isBinary ? new Uint8Array(fileContent) : fileContent;
    const blob = new Blob([blobPart], { type: mimeType });
    const formData = new FormData();
    formData.append('chat_id', cleanChatId);
    formData.append('document', blob, fileName);
    formData.append('caption', caption);
    formData.append('parse_mode', 'HTML');

    const res = await fetch(`https://api.telegram.org/bot${cleanToken}/sendDocument`, {
      method: 'POST',
      body: formData
    });
    const data = await res.json();
    if (data.ok === true) return { success: true };
    return { success: false, error: data.description || 'عدم تایید آپلود توسط تلگرام' };
  } catch (err: any) {
    return { success: false, error: err.message || 'خطای شبکه ارسال فایل به تلگرام' };
  }
}

// ------------------------------------------------------------------------------
// 2. BALE MESSENGER BOT SENDER & TESTER (پیام‌رسان بله)
// ------------------------------------------------------------------------------
export async function testBaleBot(token: string): Promise<BotOperationResult> {
  const cleanToken = token.trim();
  if (!cleanToken) return { success: false, error: 'توکن ربات بله خالی است.' };

  // 1. Server proxy first (Bale does NOT allow browser CORS)
  try {
    const res = await serverFetch('/api/bot/bale/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: cleanToken })
    });
    if (res.ok) {
      const data = await res.json();
      if (data.ok) {
        return {
          success: true,
          botName: data.bot?.first_name || data.bot?.username || 'ربات بله',
          username: data.bot?.username
        };
      } else {
        return { success: false, error: data.error || 'توکن نامعتبر است یا در بله یافت نشد.' };
      }
    }
  } catch (err) {}

  // 2. Direct fallback (for non-browser environments like Tauri native)
  try {
    const url = `https://tapi.bale.ai/bot${cleanToken}/getMe`;
    const res = await fetch(url);
    const data = await res.json();
    if (data.ok) {
      return {
        success: true,
        botName: data.result?.first_name || data.result?.username || 'ربات بله',
        username: data.result?.username
      };
    }
    return { success: false, error: data.description || 'احراز هویت بله ناموفق بود.' };
  } catch (err: any) {
    return { success: false, error: 'خطای ارتباط با سرورهای پیام‌رسان بله.' };
  }
}

export async function sendBaleMessage(token: string, chatId: string, text: string): Promise<BotOperationResult> {
  const cleanToken = token.trim();
  const cleanChatId = chatId.trim();
  if (!cleanToken || !cleanChatId) return { success: false, error: 'توکن یا چت‌آیدی خالی است.' };

  // 1. Try server proxy first (Mandatory for browsers & Tauri WebView2 due to Bale CORS restrictions)
  try {
    const proxyRes = await serverFetch('/api/bot/bale/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: cleanToken, chatId: cleanChatId, text })
    });
    if (proxyRes.ok) {
      const data = await proxyRes.json();
      if (data.ok) return { success: true };
      return { success: false, error: data.error || 'ارسال به بله ناموفق بود' };
    }
  } catch (proxyErr) {}

  // 2. Direct fallback (Tauri native)
  const url = `https://tapi.bale.ai/bot${cleanToken}/sendMessage`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: cleanChatId,
        text
      })
    });
    const data = await res.json();
    if (data.ok === true) return { success: true };
    return { success: false, error: data.description || 'پاسخ ناموفق از پیام‌رسان بله' };
  } catch (err: any) {
    return { success: false, error: err.message || 'خطای ارتباط مستقیم با بله' };
  }
}

export async function sendBaleDocument(
  token: string,
  chatId: string,
  fileContent: string | Uint8Array,
  fileName: string,
  caption: string
): Promise<BotOperationResult> {
  const cleanToken = token.trim();
  const cleanChatId = chatId.trim();
  if (!cleanToken || !cleanChatId) return { success: false, error: 'توکن یا چت‌آیدی خالی است.' };

  const isBinary = fileContent instanceof Uint8Array;

  // 1. Try server proxy first
  try {
    const proxyRes = await serverFetch('/api/bot/bale/document', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        isBinary
          ? {
              token: cleanToken,
              chatId: cleanChatId,
              fileContentBase64: uint8ArrayToBase64(fileContent),
              fileName,
              caption
            }
          : {
              token: cleanToken,
              chatId: cleanChatId,
              fileContent,
              fileName,
              caption
            }
      )
    });
    if (proxyRes.ok) {
      const data = await proxyRes.json();
      if (data.ok) return { success: true };
      return { success: false, error: data.error || 'خطای سرور در آپلود فایل به بله' };
    }
  } catch (proxyErr) {}

  // 2. Direct fallback
  try {
    const lower = fileName.toLowerCase();
    const mimeType = lower.endsWith('.gz')
      ? 'application/gzip'
      : lower.endsWith('.sql')
      ? 'application/sql;charset=utf-8'
      : 'application/octet-stream';
    const blobPart: BlobPart = isBinary ? new Uint8Array(fileContent) : fileContent;
    const blob = new Blob([blobPart], { type: mimeType });
    const formData = new FormData();
    formData.append('chat_id', cleanChatId);
    formData.append('document', blob, fileName);
    formData.append('caption', caption);

    const res = await fetch(`https://tapi.bale.ai/bot${cleanToken}/sendDocument`, {
      method: 'POST',
      body: formData
    });
    const data = await res.json();
    if (data.ok === true) return { success: true };
    return { success: false, error: data.description || 'عدم پذیرش فایل توسط بله' };
  } catch (err: any) {
    return { success: false, error: err.message || 'خطای شبکه ارسال فایل به بله' };
  }
}

// ------------------------------------------------------------------------------
// 3. FULL BACKUP DISPATCHER (To Telegram & Bale)
// ------------------------------------------------------------------------------
export async function dispatchBackupToBots(
  settings: AppSettings,
  isManual: boolean = false
): Promise<BotDispatchResult> {
  const errors: string[] = [];
  let telegramSent = 0;
  let baleSent = 0;

  const now = new Date();
  const jalaliDateStr = formatJalali(now, 'yyyy/MM/dd - HH:mm');
  const fileDateStr = formatJalali(now, 'yyyyMMdd_HHmm');
  const fileName = `ArkaPos_PostgreSQL_Backup_${fileDateStr}.sql`;

  // 0. Ensure any local changes and client changes are synced before creating the backup
  try {
    await pushLocalDbToServer().catch(() => {});
    await pullServerDbIfNewer().catch(() => {});

    // 1. Try server-side 24/7 autonomous PostgreSQL .sql dispatcher first (fast & reliable on Linux/Windows server)
    const srvRes = await serverFetch('/api/bot/backup/dispatch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    });
    if (srvRes.ok) {
      const data = await srvRes.json();
      if (data?.ok) {
        if (settings.id) {
          try {
            await db.settings.update(settings.id, {
              lastAutoBackupTime: new Date().toISOString()
            });
          } catch (e) {}
        }
        return {
          success: true,
          telegramSent: data.telegramSent || 0,
          baleSent: data.baleSent || 0,
          errors: data.errors || [],
          timestamp: data.timestamp || jalaliDateStr
        };
      }
    }
  } catch (srvErr) {
    // Server not reached, fall back to direct client PostgreSQL .sql dispatch
  }

  // 2. Gather authoritative PostgreSQL .sql dump & stats for direct dispatch (ZERO JSON!)
  let backupSql = '';
  let ordersCount = 0;
  let menuCount = 0;
  let warehouseCount = 0;

  try {
    backupSql = await exportPostgreSqlDump();
    ordersCount = await db.orders.count();
    menuCount = await db.menuItems.count();
    warehouseCount = await db.warehouses.count();
  } catch (e: any) {
    errors.push(`خطا در ایجاد فایل پشتیبان PostgreSQL: ${e.message || e}`);
    return {
      success: false,
      telegramSent: 0,
      baleSent: 0,
      errors,
      timestamp: jalaliDateStr
    };
  }

  let uploadPayload: string | Uint8Array = backupSql;
  let finalFileName = fileName;
  const rawKb = (new TextEncoder().encode(backupSql).length / 1024).toFixed(1);
  let sizeText = `${rawKb} کیلوبایت`;

  if (supportsNativeGzip()) {
    try {
      const gzBytes = await compressTextToGzipBytes(backupSql);
      uploadPayload = gzBytes;
      finalFileName = `${fileName}.gz`;
      const gzKb = (gzBytes.length / 1024).toFixed(1);
      sizeText = `${gzKb} کیلوبایت فشرده (نسخه خام: ${rawKb} KB)`;
    } catch {}
  }

  const restaurantName = settings.restaurantName || 'سامانه آرکا';
  const modeText = isManual ? '⚡️ پشتیبان‌گیری دستی و آنی' : '⏱ پشتیبان‌گیری خودکار و دوره‌ای';

  const caption = `💾 <b>فایل پشتیبان فشرده PostgreSQL آرکا (${finalFileName.endsWith('.gz') ? '.sql.gz' : '.sql'})</b>\n\n` +
    `🏢 مجموعه: <b>${restaurantName}</b>\n` +
    `🗄 فرمت فایل: <code>${finalFileName.endsWith('.gz') ? 'PostgreSQL SQL Gzip (.sql.gz)' : 'PostgreSQL SQL (.sql)'}</code>\n` +
    `📅 زمان تهیه: <code>${jalaliDateStr}</code>\n` +
    `🔖 نوع: ${modeText}\n` +
    `📊 آمار: <b>${ordersCount}</b> فاکتور | <b>${menuCount}</b> محصول | <b>${warehouseCount}</b> انبار\n` +
    `🗜 حجم فایل: <b>${sizeText}</b>\n\n` +
    `🔒 <i>این فایل دامپ کامل و تراکنشی PostgreSQL است و مستقیماً در تنظیمات آرکا قابل بازیابی می‌باشد.</i>`;

  const plainCaption = `💾 فایل پشتیبان فشرده PostgreSQL آرکا (${finalFileName.endsWith('.gz') ? '.sql.gz' : '.sql'})\n` +
    `مجموعه: ${restaurantName}\n` +
    `فرمت: ${finalFileName.endsWith('.gz') ? 'PostgreSQL SQL Gzip (.sql.gz)' : 'PostgreSQL SQL (.sql)'}\n` +
    `زمان: ${jalaliDateStr}\n` +
    `نوع: ${modeText}\n` +
    `آمار: ${ordersCount} فاکتور | ${menuCount} محصول\n` +
    `حجم فایل: ${sizeText}\n` +
    `جهت بازیابی مستقیم به تنظیمات > پشتیبان‌گیری و بازیابی مراجعه کنید.`;

  // 3. Dispatch Bale FIRST (domestic Net-Melli priority) and Telegram concurrently so blocked Telegram never stalls Bale
  const baleToken = settings.baleBotToken?.trim();
  const rawBale = `${settings.baleAdminChatIds || ''} ${(settings as any).baleChatId || ''}`.trim();
  const baleChatIds = parseChatIds(rawBale);
  const baleEnabled = settings.baleBackupEnabled ?? (baleToken && baleChatIds.length > 0);

  const tgToken = settings.telegramBotToken?.trim();
  const rawTg = `${settings.telegramAdminChatIds || ''} ${(settings as any).telegramChatId || ''}`.trim();
  const tgChatIds = parseChatIds(rawTg);
  const tgEnabled = settings.telegramBackupEnabled ?? (tgToken && tgChatIds.length > 0);

  const sendBaleAll = async () => {
    if (!(baleEnabled && baleToken && baleChatIds.length > 0)) return;
    for (const chatId of baleChatIds) {
      try {
        const res = await sendBaleDocument(baleToken, chatId, uploadPayload, finalFileName, plainCaption);
        if (res.success) {
          baleSent++;
        } else {
          errors.push(`بله (${chatId}): ${res.error || 'ارسال ناموفق'}`);
        }
      } catch (err: any) {
        errors.push(`خطا در ارسال به بله (${chatId}): ${err.message || err}`);
      }
    }
  };

  const sendTelegramAll = async () => {
    if (!(tgEnabled && tgToken && tgChatIds.length > 0)) return;
    for (const chatId of tgChatIds) {
      try {
        const res = await sendTelegramDocument(tgToken, chatId, uploadPayload, finalFileName, caption);
        if (res.success) {
          telegramSent++;
        } else {
          errors.push(`تلگرام (${chatId}): ${res.error || 'ارسال ناموفق'}`);
        }
      } catch (err: any) {
        errors.push(`خطا در ارسال به تلگرام (${chatId}): ${err.message || err}`);
      }
    }
  };

  await Promise.allSettled([sendBaleAll(), sendTelegramAll()]);

  const success = (telegramSent > 0 || baleSent > 0) || (tgChatIds.length === 0 && baleChatIds.length === 0);

  // 5. Update lastAutoBackupTime in settings
  if (success && settings.id) {
    try {
      await db.settings.update(settings.id, {
        lastAutoBackupTime: new Date().toISOString()
      });
    } catch (e) {}
  }

  return {
    success,
    telegramSent,
    baleSent,
    errors,
    timestamp: jalaliDateStr
  };
}

// ------------------------------------------------------------------------------
// 4. CUSTOMER CLUB WALLET & STATEMENT BOT DISPATCHER (Telegram & Bale)
// ------------------------------------------------------------------------------
export async function sendCustomerWalletStatusToBot(params: {
  customer: import('./db').Customer;
  creditDebt: number;
  totalSpent: number;
  orderCount: number;
  portalUrl: string;
  recentTransactions?: Array<{ date: Date; description: string; amount: number; isPositive?: boolean }>;
}): Promise<{ success: boolean; sentCount: number; errors: string[] }> {
  const { customer, creditDebt, totalSpent, orderCount, portalUrl, recentTransactions = [] } = params;
  const settings = await db.settings.toCollection().first();
  if (!settings) {
    return { success: false, sentCount: 0, errors: ['تنظیمات سیستم یافت نشد.'] };
  }

  const restaurantName = settings.restaurantName || 'باشگاه مشتریان آرکا';
  const nowStr = formatJalali(new Date(), 'yyyy/MM/dd - HH:mm');
  const walletBal = customer.walletBalance || 0;
  const fmt = (n: number) => formatCurrency(n, settings.currencyUnit);

  const recentLinesHtml = recentTransactions.slice(0, 5).map(t => {
    const dStr = formatJalali(new Date(t.date), 'yyyy/MM/dd');
    return `• <code>${dStr}</code> | ${t.description}: <b>${fmt(t.amount)}</b>`;
  }).join('\n');

  const recentLinesPlain = recentTransactions.slice(0, 5).map(t => {
    const dStr = formatJalali(new Date(t.date), 'yyyy/MM/dd');
    return `• ${dStr} | ${t.description}: ${fmt(t.amount)}`;
  }).join('\n');

  const htmlMsg =
    `💳 <b>صورتحساب و کیف پول باشگاه مشتریان (${restaurantName})</b>\n\n` +
    `👤 نام مشترک: <b>${customer.name || 'مشتری گرامی'}</b>\n` +
    `🔢 کد اشتراک: <code>${customer.subscriptionCode || '-'}</code>\n` +
    `📱 شماره همراه: <code>${customer.phone}</code>\n` +
    (customer.birthDate ? `🎂 تاریخ تولد: <code>${customer.birthDate}</code>\n` : '') +
    `────────────────────\n` +
    `🟢 <b>موجودی کیف پول:</b> <b>${fmt(walletBal)}</b>\n` +
    `🔴 <b>مانده بدهی نسیه (صورتحساب):</b> <b>${fmt(creditDebt)}</b>\n` +
    `🛍 <b>مجموع خریدها:</b> ${orderCount} فاکتور (${fmt(totalSpent)})\n` +
    `⭐ <b>امتیاز وفاداری:</b> ${customer.loyaltyPoints || 0} امتیاز\n` +
    (recentLinesHtml ? `────────────────────\n📋 <b>آخرین گردش حساب:</b>\n${recentLinesHtml}\n` : '') +
    `────────────────────\n` +
    `🔗 <b>لینک اختصاصی کیف پول، پرداخت و ثبت سفارش آنلاین:</b>\n` +
    `${portalUrl}\n\n` +
    `🕒 زمان استعلام: <code>${nowStr}</code>`;

  const plainMsg =
    `💳 صورتحساب و کیف پول باشگاه مشتریان (${restaurantName})\n\n` +
    `👤 نام مشترک: ${customer.name || 'مشتری گرامی'}\n` +
    `🔢 کد اشتراک: ${customer.subscriptionCode || '-'}\n` +
    `📱 شماره همراه: ${customer.phone}\n` +
    (customer.birthDate ? `🎂 تاریخ تولد: ${customer.birthDate}\n` : '') +
    `--------------------\n` +
    `🟢 موجودی کیف پول: ${fmt(walletBal)}\n` +
    `🔴 مانده بدهی نسیه: ${fmt(creditDebt)}\n` +
    `🛍 مجموع خریدها: ${orderCount} فاکتور (${fmt(totalSpent)})\n` +
    `⭐ امتیاز وفاداری: ${customer.loyaltyPoints || 0} امتیاز\n` +
    (recentLinesPlain ? `--------------------\n📋 آخرین گردش حساب:\n${recentLinesPlain}\n` : '') +
    `--------------------\n` +
    `🔗 لینک اختصاصی کیف پول، پرداخت و ثبت درخواست خرید:\n` +
    `${portalUrl}\n\n` +
    `🕒 زمان استعلام: ${nowStr}`;

  const errors: string[] = [];
  let sentCount = 0;

  // Gather Telegram recipients (customer's own Telegram Chat ID + Admin Chat IDs)
  const tgToken = settings.telegramBotToken?.trim();
  const tgTargets = new Set<string>([
    ...parseChatIds(customer.telegramChatId),
    ...parseChatIds(settings.telegramAdminChatIds)
  ]);

  if (tgToken && tgTargets.size > 0) {
    for (const chatId of tgTargets) {
      const res = await sendTelegramMessage(tgToken, chatId, htmlMsg);
      if (res.success) sentCount++;
      else errors.push(`تلگرام (${chatId}): ${res.error}`);
    }
  }

  // Gather Bale recipients (customer's own Bale Chat ID + Admin Chat IDs)
  const baleToken = settings.baleBotToken?.trim();
  const baleTargets = new Set<string>([
    ...parseChatIds(customer.baleChatId),
    ...parseChatIds(settings.baleAdminChatIds)
  ]);

  if (baleToken && baleTargets.size > 0) {
    for (const chatId of baleTargets) {
      const res = await sendBaleMessage(baleToken, chatId, plainMsg);
      if (res.success) sentCount++;
      else errors.push(`بله (${chatId}): ${res.error}`);
    }
  }

  if (tgTargets.size === 0 && baleTargets.size === 0) {
    errors.push('هیچ توکن یا چت‌آیدی برای تلگرام یا بله در تنظیمات یا پروفایل مشتری ثبت نشده است.');
  }

  return {
    success: sentCount > 0,
    sentCount,
    errors
  };
}

