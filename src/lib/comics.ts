import { Directory, File, Paths } from 'expo-file-system';
import type { SQLiteDatabase } from 'expo-sqlite';
import { getChatConfig, PROVIDERS } from './chat';
import { Asset } from 'expo-asset';
import { Image } from 'react-native';
import { ComicVideo } from '../../modules/comic-video';
import { BED_VOLUME, comicCast, panelLines, panelRegions, videoTimeline, type Region } from './comicMotion';
import { comicPrompt, drawingPrompt, parseComicScript, type ComicScript } from './comicScript';
import { clipSeconds, keepSample, playable, synthesize } from './tts';
import { aboutUser, renderNotes } from './context';
import { getSetting, setSetting, tooManyTries } from './db';
import { drawGemini } from './gemini';
import { getKey } from './keys';
import type { Note } from './notes';
import { notify } from './notify';
import { photosDir } from './photos';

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
  const look = (await getSetting(db, 'comics.look', '')).trim() || (await looksFromJournal(db));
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

// words people use about their own looks, in English and Turkish (the search ignores ş/ç/ı)
const LOOK_WORDS = ['beard', 'glasses', 'hair', 'haircut', 'bald', 'mustache', 'moustache', 'tall', 'hoodie', 'jacket', 'sakal', 'gozluk', 'gozlug', 'sac', 'tras', 'biyik', 'mont', 'kapusonlu'];

/**
 * How they look, from what the journal says (no photo of them is ever needed): the lines that mention their
 * beard, glasses, hair, clothes…, and photo captions that describe a person. Used until the first comic fixes
 * the look (it's then kept, so every comic draws the same person). Selfies in the journal go to the artist too.
 */
async function looksFromJournal(db: SQLiteDatabase): Promise<string> {
  const query = LOOK_WORDS.map((w) => `${w}*`).join(' OR '); // prefixes: "sakalımı" is a "sakal" too
  const rows = await db
    .getAllAsync<{ body: string }>('SELECT n.body FROM notes_fts f JOIN notes n ON n.id = f.rowid WHERE notes_fts MATCH ? ORDER BY n.created_at DESC LIMIT 12', query)
    .catch(() => []);
  const words = new RegExp(`\\b(${LOOK_WORDS.join('|')})`, 'i');
  const plain = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i');
  const lines = rows
    .flatMap((r) => r.body.split(/[.!?\n]+\s*/))
    .filter((l) => words.test(plain(l)))
    .map((l) => l.trim().slice(0, 200))
    .slice(0, 10);
  const captions = await db
    .getAllAsync<{ caption: string }>("SELECT caption FROM photos WHERE caption LIKE '%selfie%' OR caption LIKE '%a man %' OR caption LIKE '%young man%' ORDER BY id DESC LIMIT 4")
    .catch(() => []);
  const all = [...lines, ...captions.map((c) => `(photo) ${c.caption.slice(0, 200)}`)];
  return all.length
    ? `Work out how they look ONLY from these lines from their journal (some may be about other people: use what is clearly about them, ` +
        `and keep the rest simple): ${all.map((l) => `"${l}"`).join(' / ')}`
    : '';
}

/** Draws a script as one comic page and keeps it. */
async function draw(db: SQLiteDatabase, s: ComicScript & { noteId?: number }, apiKey: string): Promise<Comic> {
  const refs: { data: string; mimeType: string }[] = [];
  const add = async (f: File) => {
    if (f.exists) refs.push({ data: await f.base64(), mimeType: /\.jpe?g$/i.test(f.uri) ? 'image/jpeg' : 'image/png' });
  };
  // who the main character is: the profile photo (You page) first, then selfies in the journal (their
  // captions say which are selfies); two pictures of them at most
  const profile = (await getSetting(db, 'profile.photo', '')).trim();
  if (profile) await add(new File(photosDir(), profile));
  const selfies = await db
    .getAllAsync<{ file: string }>("SELECT file FROM photos WHERE caption LIKE '%selfie%' ORDER BY id DESC LIMIT 2")
    .catch(() => []);
  for (const p of selfies.slice(0, 2 - refs.length)) await add(new File(photosDir(), p.file));
  const withSelfies = refs.length;
  // the last comic shows the characters as drawn: drawn again the same way
  const prev = await db.getFirstAsync<{ file: string }>('SELECT file FROM comics ORDER BY at DESC LIMIT 1');
  if (prev) await add(new File(comicsDir(), prev.file));
  const name = (await getSetting(db, 'name', '')).trim() || 'the main character';
  const pic = await drawGemini(apiKey, MODEL, drawingPrompt(s, refs.length > withSelfies, withSelfies, name));
  s = { ...s, layout: 'rows' }; // how it was asked to be laid out (the motion comic's fallback)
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
  // the first comic fixes how they look: from now on the same description (editable in Settings later)
  if (!(await getSetting(db, 'comics.look', '')).trim()) {
    const name = (await getSetting(db, 'name', '')).trim().toLowerCase();
    const me = s.cast.find((c) => name && c.name.toLowerCase().includes(name)) ?? s.cast[0];
    if (me?.look) await setSetting(db, 'comics.look', me.look);
  }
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

/** A panel's voice file (made once, kept next to the page, so playing it again costs nothing). */
const voiceFile = (c: Comic, i: number) => new File(comicsDir(), `${c.file.replace(/\.\w+$/, '')}-p${i}.wav`);

/**
 * The motion comic's voices: one clip per panel (narrator, characters, sound effects), made the first time
 * it plays. Returns each panel's clip, or null for a panel where nothing is said.
 */
export async function voicePanels(db: SQLiteDatabase, c: Comic, onStep: (done: number, total: number) => void): Promise<(string | null)[]> {
  const me = (await getSetting(db, 'name', '')).trim();
  const cast = comicCast(c.script, me);
  const out: (string | null)[] = [];
  for (let i = 0; i < c.script.panels.length; i++) {
    onStep(i, c.script.panels.length);
    const lines = panelLines(c.script.panels[i]);
    const f = voiceFile(c, i);
    if (!lines.length) out.push(null);
    else if (playable(f)) out.push(f.uri);
    else out.push(keepSample(await synthesize(lines, cast), f));
  }
  onStep(c.script.panels.length, c.script.panels.length);
  return out;
}

/**
 * Where a comic's panels are: found in the picture (by the gaps between them) and remembered; when they can't
 * be found (or the count is off), where the artist was asked to put them.
 */
export async function panelsOf(db: SQLiteDatabase, c: Comic): Promise<Region[]> {
  const n = c.script.panels.length;
  const asRegion = (r: number[]): Region => ({ x: r[0], y: r[1], w: r[2], h: r[3] });
  if (c.script.regions?.length === n) return c.script.regions.map(asRegion);
  try {
    const found = (await ComicVideo?.panels(comicUri(c.file))) ?? [];
    if (found.length === n) {
      c.script = { ...c.script, regions: found };
      await db.runAsync('UPDATE comics SET script = ? WHERE id = ?', JSON.stringify(c.script), c.id);
      return found.map(asRegion);
    }
  } catch {}
  return panelRegions(n, c.script.layout);
}

/** The video's size: tall, for a phone (WhatsApp status, Instagram stories, Shorts). */
const VIDEO = { width: 1080, height: 1920, fps: 30 };
export const canMakeVideo = () => !!ComicVideo;

/**
 * The motion comic as an MP4 (made on the phone, modules/comic-video): the same camera path and voices as ▶ Play,
 * the ukulele under it. Kept next to the page, so sharing it again is instant.
 */
export async function comicVideo(db: SQLiteDatabase, c: Comic, onStep: (msg: string) => void): Promise<string> {
  if (!ComicVideo) throw new Error('Making videos needs the newest Lifelog (1.0.135 or later).');
  const out = new File(comicsDir(), `${c.file.replace(/\.\w+$/, '')}.mp4`);
  if (out.exists && (out.size ?? 0) > 0) return out.uri;
  const clips = await voicePanels(db, c, (done, total) => onStep(`🎙️ Voices ${Math.min(done + 1, total)} of ${total}…`));
  onStep('🎬 Making the video…');
  const page = new File(comicsDir(), c.file);
  const size = await new Promise<{ w: number; h: number }>((ok) => Image.getSize(page.uri, (w, h) => ok({ w, h }), () => ok({ w: 3, h: 4 })));
  const tl = videoTimeline(await panelsOf(db, c), clips.map((u) => (u ? (clipSeconds(u) ?? 0) * 1000 : null)), size.w, size.h, VIDEO.width / VIDEO.height);
  const asRect = (r: { x: number; y: number; w: number; h: number }) => [r.x, r.y, r.w, r.h];
  const bed = await Asset.fromModule(require('../../assets/sounds/commercial-bed.mp3'))
    .downloadAsync()
    .then((a) => a.localUri)
    .catch(() => null);
  await ComicVideo.render({
    ...VIDEO,
    image: page.uri,
    out: out.uri,
    shots: tl.shots.map((s) => ({ from: asRect(s.from), to: asRect(s.to), ms: s.ms, ease: s.ease })),
    clips: tl.clips.map((k) => ({ path: clips[k.panel]!, atMs: k.atMs })),
    bed,
    bedVolume: BED_VOLUME,
  });
  return out.uri;
}

/** Deletes a comic (only when you ask: they're kept for good otherwise). */
export async function deleteComic(db: SQLiteDatabase, id: number): Promise<void> {
  const c = await getComic(db, id);
  if (!c) return;
  await db.runAsync('DELETE FROM comics WHERE id = ?', id);
  const f = new File(comicsDir(), c.file);
  if (f.exists) f.delete();
  c.script.panels.forEach((_, i) => {
    const v = voiceFile(c, i);
    if (v.exists) v.delete();
  });
  const video = new File(comicsDir(), `${c.file.replace(/\.\w+$/, '')}.mp4`);
  if (video.exists) video.delete();
}

