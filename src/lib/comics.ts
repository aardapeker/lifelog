import { Directory, File, Paths } from 'expo-file-system';
import type { SQLiteDatabase } from 'expo-sqlite';
import { getChatConfig, PROVIDERS } from './chat';
import { comicPrompt, drawingPrompt, parseComicScript, type ComicScript } from './comicScript';
import { aboutUser, renderNotes } from './context';
import { getSetting, setSetting, tooManyTries } from './db';
import { drawGemini } from './gemini';
import { getKey } from './keys';
import type { Note } from './notes';
import { notify } from './notify';

/*
 * Comic strips of the funny moments in the journal. Like the friend's movie references, it's rare and has to be
 * earned: now and then the AI reads the newest entries, and when one is genuinely funny (and drawable) it writes a
 * 3–4 panel script, and a Gemini image model draws it as one comic book page (American comic meets manga). The
 * page is saved as a file and kept for good (and in backups); the earlier comic goes along as a reference, so
 * Arda and Şemistan keep looking like themselves.
 */

export type Comic = { id: number; note_id: number | null; title: string; script: ComicScript; file: string; at: number };

const DAY = 86_400_000;
/** At most one comic in this many days (it's a treat, and each page costs a few cents). */
const MIN_GAP = 4 * DAY;
const MODEL = 'gemini-3.1-flash-image'; // keeps characters from a reference picture; text in bubbles comes out right

export function comicsDir(): Directory {
  const dir = new Directory(Paths.document, 'comics');
  if (!dir.exists) dir.create({ intermediates: true });
  return dir;
}
export const comicUri = (file: string) => new File(comicsDir(), file).uri;

type Row = Omit<Comic, 'script'> & { script: string };
const fromRow = (r: Row): Comic => ({ ...r, script: parseComicScript(r.script) ?? { funny: true, title: r.title, panels: [], cast: [] } });

export async function listComics(db: SQLiteDatabase): Promise<Comic[]> {
  return (await db.getAllAsync<Row>('SELECT * FROM comics ORDER BY at DESC')).map(fromRow);
}
export async function getComic(db: SQLiteDatabase, id: number): Promise<Comic | null> {
  const r = await db.getFirstAsync<Row>('SELECT * FROM comics WHERE id = ?', id);
  return r ? fromRow(r) : null;
}

/** The AI's pick from these entries: a script, or null when nothing is funny enough (most of the time). */
async function writeScript(db: SQLiteDatabase, notes: Note[], force: boolean): Promise<(ComicScript & { noteId?: number }) | null> {
  const chat = await getChatConfig(db);
  if (!chat.apiKey) throw new Error('Add an AI key in Settings first.');
  const look = (await getSetting(db, 'comics.look', '')).trim();
  const reply = await PROVIDERS[chat.provider].complete({
    apiKey: chat.apiKey,
    model: chat.model,
    json: true,
    maxTokens: 1800,
    temperature: 1,
    feature: 'comics',
    system: comicPrompt(force, look) + '\n\n' + (await aboutUser(db)),
    prompt: `Entries (each has its id):\n${notes.map((n) => `#${n.id} ${renderNotes([n])}`).join('\n\n---\n\n')}`,
  });
  const s = parseComicScript(reply);
  if (!s?.funny || s.panels.length < 2) return null;
  return s;
}

/** Draws a script as one comic page and keeps it. */
async function draw(db: SQLiteDatabase, s: ComicScript & { noteId?: number }, apiKey: string): Promise<Comic> {
  // the last comic shows the characters: drawn again the same way
  const prev = await db.getFirstAsync<{ file: string }>('SELECT file FROM comics ORDER BY at DESC LIMIT 1');
  const refs: { data: string; mimeType: string }[] = [];
  if (prev) {
    const f = new File(comicsDir(), prev.file);
    if (f.exists) refs.push({ data: await f.base64(), mimeType: prev.file.endsWith('.jpg') ? 'image/jpeg' : 'image/png' });
  }
  const pic = await drawGemini(apiKey, MODEL, drawingPrompt(s, refs.length > 0));
  const file = `${Date.now()}.${pic.mimeType.includes('jpeg') ? 'jpg' : 'png'}`;
  const f = new File(comicsDir(), file);
  f.create();
  await f.write(pic.data, { encoding: 'base64' });
  const at = Date.now();
  const r = await db.runAsync(
    'INSERT INTO comics (note_id, title, script, file, at) VALUES (?, ?, ?, ?, ?)',
    s.noteId ?? null,
    s.title,
    JSON.stringify(s),
    file,
    at,
  );
  return { id: r.lastInsertRowId, note_id: s.noteId ?? null, title: s.title, script: s, file, at };
}

/**
 * The background job: now and then the newest entries are read once for a funny moment; at most one comic in
 * four days, and only when one is really there. Each entry is looked at once.
 */
export async function maybeMakeComic(db: SQLiteDatabase): Promise<Comic | null> {
  if ((await getSetting(db, 'comics.enabled', '1')) !== '1') return null;
  const apiKey = await getKey('gemini');
  if (!apiKey) return null; // the drawing needs Gemini
  const last = Number(await getSetting(db, 'comics.last', '0'));
  if (Date.now() - last < MIN_GAP) return null;
  const today = new Date().toDateString();
  if ((await getSetting(db, 'comics.tried', '')) === today) return null; // once a day at most
  const since = Number(await getSetting(db, 'comics.seenUpTo', String(Date.now() - 3 * DAY)));
  const notes = await db.getAllAsync<Note>('SELECT * FROM notes WHERE created_at > ? ORDER BY created_at LIMIT 12', since);
  if (!notes.length) return null;
  await setSetting(db, 'comics.tried', today);
  const newest = String(notes[notes.length - 1].created_at);
  try {
    const s = await writeScript(db, notes, false);
    if (!s) {
      await setSetting(db, 'comics.seenUpTo', newest); // nothing comic-worthy in these: not looked at again
      return null;
    }
    const c = await draw(db, s, apiKey);
    await setSetting(db, 'comics.seenUpTo', newest);
    await setSetting(db, 'comics.last', String(c.at));
    await notify({ title: `💥 New comic: ${c.title}`, body: 'Your day, drawn as a comic book page.', data: { kind: 'comic', id: c.id } }).catch(() => {});
    return c;
  } catch (e) {
    // offline or out of credits: tried again another day; a script that keeps failing is skipped
    if (await tooManyTries(db, `comic.${newest}`, e)) await setSetting(db, 'comics.seenUpTo', newest);
    return null;
  }
}

/** "Make one now": the funniest moment of the last week, even if it's only a little funny. */
export async function makeComicNow(db: SQLiteDatabase): Promise<Comic> {
  const apiKey = await getKey('gemini');
  if (!apiKey) throw new Error('Comics are drawn by Gemini: add a Gemini key in Settings → AI.');
  const notes = await db.getAllAsync<Note>('SELECT * FROM notes WHERE created_at > ? ORDER BY created_at DESC LIMIT 15', Date.now() - 7 * DAY);
  if (!notes.length) throw new Error('Write something first: there are no entries from the last week.');
  const s = await writeScript(db, notes.reverse(), true);
  if (!s) throw new Error("Couldn't find a moment to draw this time. Try again after your next entry.");
  const c = await draw(db, s, apiKey);
  await setSetting(db, 'comics.last', String(c.at));
  return c;
}

/** Deletes a comic (only when you ask: they're kept for good otherwise). */
export async function deleteComic(db: SQLiteDatabase, id: number): Promise<void> {
  const c = await getComic(db, id);
  if (!c) return;
  await db.runAsync('DELETE FROM comics WHERE id = ?', id);
  const f = new File(comicsDir(), c.file);
  if (f.exists) f.delete();
}

