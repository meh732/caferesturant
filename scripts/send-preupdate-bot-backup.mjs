#!/usr/bin/env node
import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import {
  initPostgresStore,
  loadStateFromPg,
  generatePgSqlDump,
  recordPgBackupSnapshot,
  closePostgresPool,
  isPostgresActive
} from '../server-pg.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const defaultDbFile = path.join(projectRoot, 'data', 'arka_db.json');

function escapeTelegramHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function parseAdminChatIds(rawAdminIds, fallbackChatId) {
  const combined = [rawAdminIds || '', fallbackChatId || ''].join(' ');
  const unique = new Set(
    combined
      .split(/[\s,;\n]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
  );
  return Array.from(unique);
}

function getJalaliDateTimeString(date = new Date()) {
  try {
    return new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 20000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function sendTelegramDoc(token, chatId, caption, buffer, filename) {
  try {
    const formData = new FormData();
    formData.append('chat_id', String(chatId).trim());
    formData.append('document', new Blob([buffer], { type: 'application/gzip' }), filename);
    if (caption) formData.append('caption', String(caption));
    formData.append('parse_mode', 'HTML');
    const res = await fetchWithTimeout(`https://api.telegram.org/bot${token}/sendDocument`, {
      method: 'POST',
      body: formData
    }, 20000);
    return await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  } catch (err) {
    return { ok: false, error: err?.name === 'AbortError' ? 'Timeout (20s)' : String(err?.message || err) };
  }
}

async function sendBaleDoc(token, chatId, caption, buffer, filename) {
  try {
    const formData = new FormData();
    formData.append('chat_id', String(chatId).trim());
    formData.append('document', new Blob([buffer], { type: 'application/gzip' }), filename);
    if (caption) formData.append('caption', String(caption).replace(/<\/?[^>]+(>|$)/g, ''));
    const res = await fetchWithTimeout(`https://tapi.bale.ai/bot${token}/sendDocument`, {
      method: 'POST',
      body: formData
    }, 20000);
    return await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  } catch (err) {
    return { ok: false, error: err?.name === 'AbortError' ? 'Timeout (20s)' : String(err?.message || err) };
  }
}

function loadJsonFallbackState() {
  try {
    if (!fs.existsSync(defaultDbFile)) return null;
    const raw = fs.readFileSync(defaultDbFile, 'utf-8');
    const parsed = JSON.parse(raw);
    if (parsed && parsed.data && typeof parsed.data === 'object') {
      return parsed;
    }
    if (parsed && typeof parsed === 'object') {
      return { version: 1, lastUpdated: Date.now(), data: parsed };
    }
  } catch (err) {
    console.warn('[BOT BACKUP] Could not read fallback JSON DB:', err?.message || err);
  }
  return null;
}

async function main() {
  const args = process.argv.slice(2);
  const reasonArg = args.find((a) => a.startsWith('--reason='))?.split('=')[1] || 'pre-update';

  let state = null;
  let pgActive = false;

  try {
    const initRes = await initPostgresStore({ dbFilePath: defaultDbFile });
    pgActive = Boolean(initRes?.active && isPostgresActive());
    if (pgActive) {
      state = await loadStateFromPg();
    }
  } catch (err) {
    console.warn('[BOT BACKUP] PostgreSQL connection skipped, trying JSON fallback:', err?.message || err);
  }

  if (!state || !state.data) {
    state = loadJsonFallbackState();
  }

  if (!state || !state.data) {
    console.log('[BOT BACKUP] No existing database state found yet. Skipping pre-update bot backup.');
    return;
  }

  const activeSettings = Array.isArray(state.data.settings) ? state.data.settings[0] : null;
  if (!activeSettings) {
    console.log('[BOT BACKUP] No system settings configured yet. Skipping pre-update bot backup.');
    return;
  }

  const tgToken = typeof activeSettings.telegramBotToken === 'string' ? activeSettings.telegramBotToken.trim() : '';
  const baleToken = typeof activeSettings.baleBotToken === 'string' ? activeSettings.baleBotToken.trim() : '';

  const tgAdmins =
    tgToken && activeSettings.telegramBackupEnabled !== false
      ? parseAdminChatIds(activeSettings.telegramAdminChatIds, activeSettings.telegramChatId)
      : [];
  const baleAdmins =
    baleToken && activeSettings.baleBackupEnabled !== false
      ? parseAdminChatIds(activeSettings.baleAdminChatIds, activeSettings.baleChatId)
      : [];

  if (tgAdmins.length === 0 && baleAdmins.length === 0) {
    console.log('[BOT BACKUP] No active Telegram or Bale bot recipients configured. Skipping pre-update bot dispatch.');
    return;
  }

  console.log(`[BOT BACKUP] Generating compressed PostgreSQL (.sql.gz) snapshot before update (Telegram: ${tgAdmins.length}, Bale: ${baleAdmins.length})...`);

  const { sql, recordCount } = await generatePgSqlDump(state);
  if (pgActive) {
    await recordPgBackupSnapshot('pre_update_bot_sql', state).catch(() => {});
  }

  const rawBuffer = Buffer.from(sql, 'utf-8');
  const buffer = zlib.gzipSync(rawBuffer, { level: 9 });

  const d = new Date();
  const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}-${String(d.getMinutes()).padStart(2, '0')}`;
  const filename = `ArkaPos_PreUpdate_Backup_${dateStr}.sql.gz`;
  const restaurantName = activeSettings.restaurantName || 'آرکا پوز';
  const jalaliStr = getJalaliDateTimeString(d);

  const ordersCount = Array.isArray(state.data.orders) ? state.data.orders.length : 0;
  const menuCount = Array.isArray(state.data.menuItems) ? state.data.menuItems.length : 0;
  const recipesCount = Array.isArray(state.data.recipes) ? state.data.recipes.length : 0;
  const warehousesCount = Array.isArray(state.data.warehouses) ? state.data.warehouses.length : 0;

  const reasonLabel =
    reasonArg === 'pre-uninstall'
      ? '⚠️ پشتیبان‌گیری اضطراری پیش از حذف نرم‌افزار'
      : '🔄 پشتیبان‌گیری خودکار پیش از شروع بروزرسانی سیستم';

  const caption =
    `💾 <b>فایل پشتیبان پیش از بروزرسانی آرکا (.sql.gz)</b>\n\n` +
    `🏢 مجموعه: <b>${escapeTelegramHtml(restaurantName)}</b>\n` +
    `🗄 موتور دیتابیس: <b>${pgActive ? '🐘 PostgreSQL (تراکنشی ACID)' : '🐘 PostgreSQL SQL Dump'}</b>\n` +
    `📅 زمان تهیه: <code>${jalaliStr}</code>\n` +
    `🔖 وضعیت: ${reasonLabel}\n` +
    `📊 آمار: <b>${ordersCount}</b> فاکتور | <b>${menuCount}</b> محصول | <b>${recipesCount}</b> فرمول | <b>${warehousesCount}</b> انبار | کل رکوردها: <b>${recordCount}</b>\n` +
    `🗜 حجم فایل فشرده: <b>${(buffer.length / 1024).toFixed(1)} کیلوبایت</b>\n\n` +
    `🔒 <i>این بکاپ پیش از شروع عملیات آپدیت به صورت خودکار برای اطمینان کامل ارسال شده است.</i>`;

  let telegramSent = 0;
  let baleSent = 0;
  const errors = [];

  // Dispatch to Telegram and Bale in parallel so a blocked Telegram network never stalls Bale
  const tasks = [];

  for (const chatId of tgAdmins) {
    tasks.push(
      sendTelegramDoc(tgToken, chatId, caption, buffer, filename).then((res) => {
        if (res?.ok) telegramSent++;
        else errors.push(`Telegram (${chatId}): ${res?.description || res?.error || 'Failed'}`);
      })
    );
  }

  for (const chatId of baleAdmins) {
    tasks.push(
      sendBaleDoc(baleToken, chatId, caption, buffer, filename).then((res) => {
        if (res?.ok) baleSent++;
        else errors.push(`Bale (${chatId}): ${res?.description || res?.error || 'Failed'}`);
      })
    );
  }

  await Promise.allSettled(tasks);

  if (telegramSent + baleSent > 0) {
    console.log(`[BOT BACKUP SUCCESS] Pre-update backup sent before update -> Telegram: ${telegramSent}/${tgAdmins.length}, Bale: ${baleSent}/${baleAdmins.length}`);
  } else {
    console.warn('[BOT BACKUP WARNING] Could not deliver pre-update backup to bots (local disk backup is still preserved).');
  }
  if (errors.length > 0) {
    for (const e of errors) {
      console.warn(`  - ${e}`);
    }
  }
}

main()
  .catch((err) => {
    console.warn('[BOT BACKUP WARNING] Pre-update bot backup encountered an error:', err?.message || err);
  })
  .finally(async () => {
    try {
      await closePostgresPool();
    } catch {}
  });
