import type { SQLiteDatabase } from 'expo-sqlite';
import { youTubeId } from './videoDock';

/*
 * My YouTube: one library of videos you picked yourself (songs, beautiful clips, anything). Only the link is
 * kept; the video streams from YouTube when it plays, in the player that shrinks to the corner (lib/videoDock).
 * Title and channel come from YouTube's public oEmbed, no key needed; the thumbnail is YouTube's own picture.
 */

export type MyVideo = { video_id: string; title: string | null; author: string | null; added_at: number };

export const thumbOf = (id: string) => `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;

export const listMyVideos = (db: SQLiteDatabase) => db.getAllAsync<MyVideo>('SELECT * FROM my_videos ORDER BY added_at DESC');

export async function inMyVideos(db: SQLiteDatabase, id: string): Promise<boolean> {
  return !!(await db.getFirstAsync('SELECT 1 FROM my_videos WHERE video_id = ?', id));
}

/** Adds a video from a link (or its id). Returns it, or throws when the text has no YouTube video in it. */
export async function addMyVideo(db: SQLiteDatabase, text: string): Promise<MyVideo> {
  const id = youTubeId(text);
  if (!id) throw new Error("That doesn't look like a YouTube video link.");
  let title: string | null = null;
  let author: string | null = null;
  try {
    const res = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`);
    if (res.ok) {
      const j = (await res.json()) as { title?: string; author_name?: string };
      title = j.title ?? null;
      author = j.author_name ?? null;
    }
  } catch {} // offline: saved without a title, filled in next time the list loads
  const v: MyVideo = { video_id: id, title, author, added_at: Date.now() };
  // added again: it moves to the top (the newest you picked)
  await db.runAsync(
    'INSERT INTO my_videos (video_id, title, author, added_at) VALUES (?, ?, ?, ?) ON CONFLICT(video_id) DO UPDATE SET added_at = excluded.added_at, title = COALESCE(excluded.title, title), author = COALESCE(excluded.author, author)',
    id,
    title,
    author,
    v.added_at,
  );
  return v;
}

export const removeMyVideo = (db: SQLiteDatabase, id: string) => db.runAsync('DELETE FROM my_videos WHERE video_id = ?', id);

/** Titles that couldn't be fetched when saved (offline), tried again. */
export async function fillMissingTitles(db: SQLiteDatabase): Promise<number> {
  const missing = await db.getAllAsync<{ video_id: string }>('SELECT video_id FROM my_videos WHERE title IS NULL LIMIT 20');
  let n = 0;
  for (const { video_id } of missing) {
    try {
      const res = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${video_id}`)}`);
      if (!res.ok) continue;
      const j = (await res.json()) as { title?: string; author_name?: string };
      await db.runAsync('UPDATE my_videos SET title = ?, author = ? WHERE video_id = ?', j.title ?? null, j.author_name ?? null, video_id);
      n++;
    } catch {}
  }
  return n;
}

/** A shuffled copy (Fisher–Yates). */
export function shuffled<T>(xs: T[]): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
