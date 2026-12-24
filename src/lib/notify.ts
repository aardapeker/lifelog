import type Ionicons from '@expo/vector-icons/Ionicons';
import { openPlayer } from './appWidth';
import type { ComponentProps } from 'react';
import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';
import { openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';
import { DB_NAME } from './db';

/*
 * Every notification the app sends goes through here, so it also lands in the 🔔 inbox:
 * check-ins, the daily message, Reads, day-off reminders, radio problems, budget warnings.
 * Scheduled ones appear in the inbox once their time has come; cancelled ones disappear from both.
 */

export type NotifyData = { kind: string; [k: string]: unknown };
export type InboxItem = { id: number; kind: string; title: string; body: string; data: string | null; at: number; read: number };

let conn: Promise<SQLiteDatabase> | null = null;
const database = () => (conn ??= openDatabaseAsync(DB_NAME));

/** Shows a notification now (at omitted) or at a time, and files it in the inbox. Returns the notification id. */
export async function notify(n: {
  title: string;
  body: string;
  data: NotifyData;
  at?: number;
  channelId?: string;
  quiet?: boolean; // only the 🔔 inbox, no buzz on the phone (small things like a milestone suggestion)
}): Promise<string> {
  const later = n.at !== undefined && n.at > Date.now() + 5000;
  const id = n.quiet ? `quiet-${Date.now()}` : await Notifications.scheduleNotificationAsync({
    content: { title: n.title, body: n.body, data: n.data },
    trigger: later
      ? { type: Notifications.SchedulableTriggerInputTypes.DATE, date: new Date(n.at!), ...(n.channelId ? { channelId: n.channelId } : {}) }
      : null,
  });
  try {
    const db = await database();
    await db.runAsync(
      'INSERT INTO inbox(notification_id, kind, title, body, data, at) VALUES (?, ?, ?, ?, ?, ?)',
      id,
      n.data.kind,
      n.title,
      n.body,
      JSON.stringify(n.data),
      later ? n.at! : Date.now(),
    );
  } catch {} // the inbox is a convenience: never let it stop a notification
  return id;
}

/** Cancels a scheduled notification, and takes it out of the inbox too. */
export async function cancelNotify(notificationId: string): Promise<void> {
  await Notifications.cancelScheduledNotificationAsync(notificationId).catch(() => {});
  try {
    // only if it hasn't shown yet: one you already got stays in the inbox
    await (await database()).runAsync('DELETE FROM inbox WHERE notification_id = ? AND at > ?', notificationId, Date.now());
  } catch {}
}

/** What has arrived so far (scheduled ones only once their time has come), newest first. */
export const inboxItems = (db: SQLiteDatabase, limit = 100) =>
  db.getAllAsync<InboxItem>('SELECT * FROM inbox WHERE at <= ? ORDER BY at DESC LIMIT ?', Date.now(), limit);

export async function unreadCount(db: SQLiteDatabase): Promise<number> {
  return (await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM inbox WHERE read = 0 AND at <= ?', Date.now()))?.n ?? 0;
}

export const markAllRead = (db: SQLiteDatabase) => db.runAsync('UPDATE inbox SET read = 1 WHERE at <= ?', Date.now());
export const markRead = (db: SQLiteDatabase, id: number) => db.runAsync('UPDATE inbox SET read = 1 WHERE id = ?', id);
export const clearInbox = (db: SQLiteDatabase) => db.runAsync('DELETE FROM inbox WHERE at <= ?', Date.now());

/** What a notification said and when it showed (to find the friend's message it became in the chat). */
export type Shown = { body?: string; at?: number };

/** Where a notification leads, from the system tray or from the inbox (one place for both). */
export function openNotification(data: Record<string, unknown> | undefined | null, shown?: Shown): void {
  if (!data) return;
  if (data.kind === 'checkin') openFriendMessage(shown);
  else if (data.kind === 'planner' && typeof data.day === 'string') router.push(`/plan/${data.day}`);
  else if (data.kind === 'read' && data.id !== undefined) router.push(`/read/${data.id}`);
  else if (data.kind === 'radio') openPlayer();
  else if (data.kind === 'radar-digest') router.push('/radar/today'); // "radio paused": straight to the player
  else if (data.kind === 'usage') router.push('/settings/ai');
  else if (data.kind === 'milestone' || data.kind === 'achievement') router.navigate('/insights');
  else if (data.kind === 'wrapped' && typeof data.month === 'string') router.push(`/wrapped/${data.month}`);
  else if (data.kind === 'comic' && data.id !== undefined) router.push(`/comics/${data.id}`);
}

/**
 * A friend's message opens its own chat, scrolled to it. (Just opening the chat tab left you wherever that chat
 * happened to be, often the middle of an older conversation.)
 */
async function openFriendMessage(shown?: Shown) {
  try {
    if (shown?.body) {
      const db = await database();
      const { deliverDue } = await import('./checkins'); // its time has come: make sure it's in the chat
      await deliverDue(db).catch(() => 0);
      const m = await friendMessage(db, shown.body, shown.at);
      if (m) return router.navigate({ pathname: '/chat', params: { id: String(m.chat_id), msg: String(m.id) } });
    }
  } catch {}
  router.navigate('/chat');
}

const friendMessage = (db: SQLiteDatabase, body: string, at = Date.now()) =>
  db.getFirstAsync<{ id: number; chat_id: number }>(
    "SELECT id, chat_id FROM messages WHERE role = 'assistant' AND content = ? ORDER BY abs(created_at - ?) LIMIT 1",
    body.trim(),
    at,
  );

/**
 * A friend's message that showed on the phone but isn't in the chat or the 🔔 inbox gets put there. It happened:
 * one was rewritten or cancelled in the app after Android had already been given it (HyperOS doesn't always let
 * go of an alarm), so the phone showed a message the app no longer had. Checked with what's in the tray when the
 * app comes to the front, and with whatever you tap.
 */
export async function keepShown(n: { id: string; title: string; body: string; data: Record<string, unknown> | null; at: number }[]): Promise<number> {
  let kept = 0;
  try {
    const db = await database();
    for (const x of n) {
      if (x.data?.kind !== 'checkin' || !x.body?.trim()) continue;
      const inInbox = await db.getFirstAsync('SELECT 1 FROM inbox WHERE notification_id = ? OR (body = ? AND abs(at - ?) < 86400000)', x.id, x.body, x.at);
      if (!inInbox)
        await db.runAsync(
          'INSERT INTO inbox(notification_id, kind, title, body, data, at) VALUES (?, ?, ?, ?, ?, ?)',
          x.id,
          'checkin',
          x.title || 'Lifelog',
          x.body,
          JSON.stringify(x.data),
          Math.min(x.at, Date.now()),
        );
      if (!(await friendMessage(db, x.body, x.at))) {
        const { addMessage, chatForIncoming } = await import('./chats');
        const { deliverDue } = await import('./checkins');
        await deliverDue(db).catch(() => 0); // the usual way first: it may just not have been delivered yet
        if (!(await friendMessage(db, x.body, x.at))) {
          const at = Math.min(x.at, Date.now());
          await addMessage(db, await chatForIncoming(db, at, 'From your friend'), 'assistant', x.body.trim(), at);
          kept++;
        }
      }
    }
  } catch {} // best effort
  return kept;
}

/** The friend's messages in the tray right now, kept (see keepShown). */
export async function keepTray(): Promise<number> {
  const shown = await Notifications.getPresentedNotificationsAsync().catch(() => []);
  return keepShown(shown.map(asShown));
}

export const asShown = (n: Notifications.Notification) => ({
  id: n.request.identifier,
  title: n.request.content.title ?? '',
  body: n.request.content.body ?? '',
  data: (n.request.content.data ?? null) as Record<string, unknown> | null,
  at: n.date || Date.now(),
});

/** Icon and label per kind, for the inbox list. */
export const KIND_LOOK: Record<string, { icon: ComponentProps<typeof Ionicons>['name']; tint: string; label: string }> = {
  checkin: { icon: 'chatbubbles-outline', tint: '#FFC46B', label: 'Your friend' },
  read: { icon: 'newspaper-outline', tint: '#C79BFF', label: 'A Read' },
  planner: { icon: 'partly-sunny-outline', tint: '#FFD86B', label: 'Day off' },
  radio: { icon: 'radio-outline', tint: '#FF9F7A', label: 'Radio' },
  usage: { icon: 'wallet-outline', tint: '#6EDC9A', label: 'AI budget' },
  milestone: { icon: 'flag-outline', tint: '#7FB2FF', label: 'Milestone' },
  'radar-digest': { icon: 'radio-button-on-outline', tint: '#8FD3FF', label: 'Radar' },
  comic: { icon: 'images-outline', tint: '#FF7AB6', label: 'A comic' },
};
