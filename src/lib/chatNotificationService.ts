import { db, ChatMessage, SystemNotification, NotificationType, User } from './db';
import { playNewOrderChime, playChimeWithFallback } from './networkSync';

// BroadcastChannel for instant multi-tab communication in desktop, mobile, and tauri
const chatBroadcastChannel = typeof window !== 'undefined' && 'BroadcastChannel' in window 
  ? new BroadcastChannel('arka_chat_events') 
  : null;

const notifBroadcastChannel = typeof window !== 'undefined' && 'BroadcastChannel' in window 
  ? new BroadcastChannel('arka_notif_events') 
  : null;

type UserLike = Pick<User, 'id' | 'username' | 'name' | 'role'> | null | undefined;

// ----------------------------------------------------------------------
// DIRECT MESSAGE & RECIPIENT FILTERING HELPERS
// ----------------------------------------------------------------------

export function buildDirectChannelId(userIdA: number, userIdB: number): string {
  const a = Number(userIdA);
  const b = Number(userIdB);
  const low = Math.min(a, b);
  const high = Math.max(a, b);
  return `dm:${low}:${high}`;
}

export function isDirectChannel(channelId?: string | null): boolean {
  return typeof channelId === 'string' && channelId.startsWith('dm:');
}

export function parseDirectChannelIds(channelId?: string | null): [number, number] | null {
  if (!isDirectChannel(channelId)) return null;
  const parts = String(channelId).split(':');
  if (parts.length !== 3) return null;
  const a = Number(parts[1]);
  const b = Number(parts[2]);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return [a, b];
}

export function getChatLastReadKey(userId?: number): string {
  return userId !== undefined && userId !== null
    ? `arka_last_read_chat_time_u_${userId}`
    : 'arka_last_read_chat_time';
}

export function getChatChannelLastReadKey(userId: number | undefined, channelId: string): string {
  const uid = userId !== undefined && userId !== null ? String(userId) : 'anon';
  return `arka_last_read_chat_ch_${uid}_${channelId}`;
}

export function markChatReadForUser(userId?: number, channelId?: string): void {
  if (typeof window === 'undefined') return;
  const nowStr = String(Date.now());
  if (channelId) {
    localStorage.setItem(getChatChannelLastReadKey(userId, channelId), nowStr);
  } else {
    localStorage.setItem(getChatLastReadKey(userId), nowStr);
    localStorage.setItem('arka_last_read_chat_time', nowStr);
  }
  try {
    window.dispatchEvent(new Event('arka_chat_read_updated'));
  } catch {}
}

export function getChatLastReadTimestamp(userId?: number, channelId?: string): number {
  if (typeof window === 'undefined') return 0;
  if (channelId) {
    const chTs = Number(localStorage.getItem(getChatChannelLastReadKey(userId, channelId)) || 0);
    if (chTs > 0) return chTs;
  }
  const userTs = Number(localStorage.getItem(getChatLastReadKey(userId)) || 0);
  if (userTs > 0) return userTs;
  return Number(localStorage.getItem('arka_last_read_chat_time') || 0);
}

export function isChatMessageFromUser(msg: ChatMessage, user: UserLike): boolean {
  if (!user) return false;
  if (msg.senderId !== undefined && user.id !== undefined) {
    return Number(msg.senderId) === Number(user.id);
  }
  if (msg.senderUsername && user.username) {
    return msg.senderUsername.trim().toLowerCase() === user.username.trim().toLowerCase();
  }
  const myName = (user.name || user.username || '').trim();
  return Boolean(myName && msg.senderName && msg.senderName.trim() === myName);
}

export function isChatMessageVisibleToUser(msg: ChatMessage, user: UserLike): boolean {
  if (!isDirectChannel(msg.channelId)) return true;
  if (!user || user.id === undefined) return false;
  const pair = parseDirectChannelIds(msg.channelId);
  if (pair) {
    return pair[0] === Number(user.id) || pair[1] === Number(user.id);
  }
  return (
    (msg.senderId !== undefined && Number(msg.senderId) === Number(user.id)) ||
    (msg.recipientId !== undefined && Number(msg.recipientId) === Number(user.id))
  );
}

/**
 * Determines whether a notification belongs to the currently logged-in user.
 * - NEVER returns true for the sender of a chat message (even for legacy notifications without senderId).
 * - For direct messages (recipientId or dm:* channel), ONLY returns true for the intended recipient.
 */
export function isNotificationForUser(notif: SystemNotification, user: UserLike): boolean {
  const meta = notif.metadata || {};

  // 1. Always exclude sender from receiving their own chat notification
  if (user) {
    if (meta.senderId !== undefined && user.id !== undefined && Number(meta.senderId) === Number(user.id)) {
      return false;
    }
    if (meta.senderUsername && user.username && String(meta.senderUsername).toLowerCase() === String(user.username).toLowerCase()) {
      return false;
    }
    if (notif.type === 'chat_message' && meta.senderId === undefined) {
      const myName = (user.name || '').trim();
      const myUsername = (user.username || '').trim();
      if (
        (meta.senderName && (meta.senderName === myName || meta.senderName === myUsername)) ||
        (myName && notif.title === `پیام جدید از ${myName}`) ||
        (myName && notif.title === `پیام خصوصی از ${myName}`) ||
        (myUsername && notif.title === `پیام جدید از ${myUsername}`)
      ) {
        return false;
      }
    }
  }

  // 2. Explicit recipient targeting (Direct Messages)
  if (meta.recipientId !== undefined && meta.recipientId !== null) {
    if (!user || user.id === undefined) return false;
    return Number(meta.recipientId) === Number(user.id);
  }

  // 3. Direct channel fallback check
  const chId = typeof meta.channelId === 'string' ? meta.channelId : (typeof notif.category === 'string' ? notif.category : '');
  if (isDirectChannel(chId)) {
    if (!user || user.id === undefined) return false;
    const pair = parseDirectChannelIds(chId);
    if (!pair) return false;
    return pair[0] === Number(user.id) || pair[1] === Number(user.id);
  }

  return true;
}

export function isNotificationReadForUser(notif: SystemNotification, userId?: number): boolean {
  if (notif.isRead) return true;
  const readBy = notif.metadata?.readByUserIds;
  if (userId !== undefined && Array.isArray(readBy)) {
    return readBy.some((id: any) => Number(id) === Number(userId));
  }
  return false;
}

// Audio synth + WAV fallback for incoming chat message (friendly pop chime)
export function playChatChime() {
  playChimeWithFallback(
    'chat-chime-v2',
    [
      { freq: 523.25, start: 0, dur: 0.16, vol: 0.36, type: 'triangle' },    // C5
      { freq: 783.99, start: 0.11, dur: 0.28, vol: 0.40, type: 'triangle' }  // G5
    ],
    [100]
  );
}

// Audio synth + WAV fallback for high-priority notification (waiter call / critical alert)
export function playAlertChime() {
  playChimeWithFallback(
    'alert-chime-v2',
    [
      { freq: 880.0, start: 0, dur: 0.16, vol: 0.50 },      // A5
      { freq: 1046.5, start: 0.18, dur: 0.18, vol: 0.52 },  // C6
      { freq: 880.0, start: 0.38, dur: 0.26, vol: 0.48 }    // A5
    ],
    [200, 90, 200]
  );
}

// ----------------------------------------------------------------------
// CHAT SERVICES
// ----------------------------------------------------------------------

export interface SendMessageOptions {
  channelId?: string;
  senderName: string;
  senderId?: number;
  senderUsername?: string;
  senderRole?: any;
  recipientId?: number;
  recipientName?: string;
  content: string;
  attachments?: any[];
  voiceNote?: {
    dataUrl: string;
    durationSeconds: number;
    mimeType?: string;
  };
}

export async function sendChatMessage(options: SendMessageOptions): Promise<ChatMessage> {
  const channelId = options.channelId || 'general';
  const isDm = isDirectChannel(channelId) || (options.recipientId !== undefined && options.recipientId !== null);
  const newMsg: ChatMessage = {
    channelId,
    senderName: options.senderName || 'پرسنل',
    senderId: options.senderId,
    senderUsername: options.senderUsername,
    senderRole: options.senderRole,
    recipientId: options.recipientId,
    recipientName: options.recipientName,
    content: options.content || '',
    attachments: options.attachments,
    voiceNote: options.voiceNote,
    createdAt: new Date(),
  };

  const id = await db.chatMessages.add(newMsg);
  newMsg.id = id;

  // Sender has already read their own message
  markChatReadForUser(options.senderId, channelId);

  // Broadcast to other tabs
  if (chatBroadcastChannel) {
    try {
      chatBroadcastChannel.postMessage({ type: 'NEW_CHAT_MESSAGE', message: newMsg });
    } catch (e) {}
  }

  // Create notification strictly for recipient(s) — silent on sender's own device!
  const preview = options.content
    ? (options.content.length > 60 ? options.content.slice(0, 60) + '...' : options.content)
    : options.voiceNote ? 'پیام صوتی (ویس) ارسال کرد' : 'یک فایل پیوست ارسال کرد';

  await createSystemNotification({
    type: 'chat_message',
    title: isDm ? `پیام خصوصی از ${options.senderName}` : `پیام جدید از ${options.senderName}`,
    message: preview,
    category: channelId,
    targetTab: 'chat',
    silentLocal: true,
    metadata: {
      messageId: id,
      channelId,
      senderId: options.senderId,
      senderUsername: options.senderUsername,
      senderName: options.senderName,
      senderRole: options.senderRole,
      recipientId: options.recipientId,
      recipientName: options.recipientName,
      isDirect: isDm,
      readByUserIds: options.senderId !== undefined ? [Number(options.senderId)] : []
    }
  });

  return newMsg;
}

// ----------------------------------------------------------------------
// NOTIFICATION SERVICES
// ----------------------------------------------------------------------

export interface CreateNotificationOptions {
  type: NotificationType;
  title: string;
  message: string;
  category?: string;
  targetTab?: string;
  metadata?: any;
  silentLocal?: boolean;
}

export async function createSystemNotification(options: CreateNotificationOptions): Promise<SystemNotification> {
  const notif: SystemNotification = {
    type: options.type,
    title: options.title,
    message: options.message,
    category: options.category,
    targetTab: options.targetTab || 'notifications',
    metadata: options.metadata,
    isRead: false,
    createdAt: new Date(),
  };

  const id = await db.systemNotifications.add(notif);
  notif.id = id;

  // Only play local chime if not marked silentLocal (e.g. sender creating a chat notification for others)
  if (!options.silentLocal) {
    if (options.type === 'waiter_call') {
      playAlertChime();
    } else if (options.type === 'chat_message') {
      playChatChime();
    } else {
      playNewOrderChime();
    }
  }

  // Broadcast
  if (notifBroadcastChannel) {
    try {
      notifBroadcastChannel.postMessage({ type: 'NEW_NOTIFICATION', notification: notif });
    } catch (e) {}
  }

  return notif;
}

export async function markNotificationAsRead(id: number, userId?: number): Promise<void> {
  const existing = await db.systemNotifications.get(id);
  if (!existing) return;

  const isGroupChat =
    existing.type === 'chat_message' &&
    !existing.metadata?.recipientId &&
    !isDirectChannel(existing.metadata?.channelId || existing.category);

  if (isGroupChat && userId !== undefined) {
    const prevList: number[] = Array.isArray(existing.metadata?.readByUserIds)
      ? existing.metadata.readByUserIds.map(Number)
      : [];
    const nextList = prevList.includes(Number(userId)) ? prevList : [...prevList, Number(userId)];
    await db.systemNotifications.update(id, {
      metadata: { ...(existing.metadata || {}), readByUserIds: nextList }
    });
    return;
  }

  await db.systemNotifications.update(id, { isRead: true });
}

export async function markChatChannelNotificationsAsRead(channelId: string, user: UserLike): Promise<void> {
  if (!channelId) return;
  const all = await db.systemNotifications
    .filter((n) => n.type === 'chat_message' && !isNotificationReadForUser(n, user?.id))
    .toArray();
  for (const n of all) {
    const notifCh = n.metadata?.channelId || n.category;
    if (notifCh === channelId && isNotificationForUser(n, user) && n.id) {
      await markNotificationAsRead(n.id, user?.id);
    }
  }
}

export async function markAllNotificationsAsRead(user?: UserLike): Promise<void> {
  const unread = await db.systemNotifications
    .filter((n) => !isNotificationReadForUser(n, user?.id) && isNotificationForUser(n, user))
    .toArray();
  for (const n of unread) {
    if (n.id) {
      await markNotificationAsRead(n.id, user?.id);
    }
  }
}

export async function deleteNotification(id: number): Promise<void> {
  await db.systemNotifications.delete(id);
}

export async function clearAllNotifications(): Promise<void> {
  await db.systemNotifications.clear();
}
