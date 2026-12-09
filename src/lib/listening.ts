import * as DocumentPicker from 'expo-document-picker';
import { cleanTitle } from './songText';
import { File } from 'expo-file-system';
import type { SQLiteDatabase } from 'expo-sqlite';
import { strFromU8, unzipSync } from 'fflate';
import { getSetting, setSetting } from './db';
import { isAudioHistory, parseHistory, slotOf, type Listen, type SongHistory } from './listenText';
import { recentlyPlayed, spotifyConnected, trackDetails } from './spotify';
import { findArtist } from './deezer';
import { mainArtist, weekStart, weekStats, type Play, type SongMeta, type WeekStats } from './listenWeek';

/*
 * Your listening history, kept by Lifelog: Spotify's API only remembers your last 50 plays and no
 * play counts, so every few hours (the background job, opening the app, starting a show) the new plays
 * are saved here. Spotify's "Extended streaming history" export can be imported once for the years
 * before. The radio's hosts use it ("you played this 9 times this week", "you haven't played this for
 * a month"). Only on your phone, in the backup like everything else.
 */

export { historyLine } from './listenText';

async function insert(db: SQLiteDatabase, rows: Listen[]): Promise<number> {
  let added = 0;
  await db.withTransactionAsync(async () => {
    const st = await db.prepareAsync(
      'INSERT OR IGNORE INTO listens (track_id, name, artist, played_at, slot, ms_played, source) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    try {
      for (const r of rows) {
        const res = await st.executeAsync(r.trackId, r.name, r.artist, r.playedAt, slotOf(r.playedAt), r.msPlayed, r.source);
        added += res.changes;
      }
    } finally {
      await st.finalizeAsync();
    }
  });
  return added;
}

let syncing: Promise<number> | null = null;

/** Saves the plays since the last time (Spotify gives the newest 50). Quietly does nothing without Spotify. */
export function syncListens(db: SQLiteDatabase): Promise<number> {
  syncing ??= (async () => {
    if (!(await spotifyConnected())) return 0;
    const after = Number(await getSetting(db, 'listens.after', '0'));
    const plays = await recentlyPlayed(after);
    if (!plays.length) return 0;
    const added = await insert(
      db,
      plays.map((p) => ({ trackId: p.track.id, name: p.track.name, artist: p.track.artist, playedAt: p.playedAt, msPlayed: null, source: 'api' as const })),
    );
    await setSetting(db, 'listens.after', String(Math.max(...plays.map((p) => p.playedAt))));
    return added;
  })().finally(() => (syncing = null));
  return syncing;
}

/**
 * Settings → Radio: pick Spotify's export (the .zip, or the Streaming_History_Audio .json files)
 * and add every song play in it. Returns how many plays were new, or null when nothing was picked.
 */
export async function importSpotifyHistory(db: SQLiteDatabase, onProgress?: (msg: string) => void): Promise<{ added: number; total: number } | null> {
  const picked = await DocumentPicker.getDocumentAsync({ type: ['application/zip', 'application/json', '*/*'], multiple: true, copyToCacheDirectory: true });
  if (picked.canceled || !picked.assets.length) return null;
  let total = 0;
  let added = 0;
  for (const asset of picked.assets) {
    const name = asset.name ?? asset.uri;
    onProgress?.(`Reading ${name}…`);
    const bytes = await new File(asset.uri).bytes();
    // a zip: only the music files inside it (it also has video and podcast history)
    const texts = /\.zip$/i.test(name) || (bytes[0] === 0x50 && bytes[1] === 0x4b)
      ? Object.entries(unzipSync(bytes, { filter: (f) => isAudioHistory(f.name) })).map(([, data]) => strFromU8(data))
      : [strFromU8(bytes)];
    for (const text of texts) {
      let rows: Listen[] = [];
      try {
        rows = parseHistory(JSON.parse(text));
      } catch {
        continue; // not a history file
      }
      total += rows.length;
      onProgress?.(`Saving ${total.toLocaleString('en')} plays…`);
      added += await insert(db, rows);
    }
  }
  if (!total) throw new Error('No song plays in that file. Pick the zip from Spotify, or the Streaming_History_Audio files in it.');
  return { added, total };
}

/** How much history there is: plays saved, and since when. */
export async function historySummary(db: SQLiteDatabase): Promise<{ plays: number; since: number | null }> {
  const r = await db.getFirstAsync<{ n: number; first: number | null }>('SELECT COUNT(*) AS n, MIN(played_at) AS first FROM listens');
  return { plays: r?.n ?? 0, since: r?.first ?? null };
}

/** Each song's plays, plays this week and last play (for the songs asked about). */
export async function songHistories(db: SQLiteDatabase, trackIds: string[], now = Date.now()): Promise<Map<string, SongHistory>> {
  const out = new Map<string, SongHistory>();
  if (!trackIds.length) return out;
  const rows = await db.getAllAsync<{ track_id: string; plays: number; week: number; last_at: number }>(
    `SELECT track_id, COUNT(*) AS plays, SUM(played_at >= ?) AS week, MAX(played_at) AS last_at
     FROM listens WHERE track_id IN (${trackIds.map(() => '?').join(',')}) GROUP BY track_id`,
    now - 7 * 86_400_000,
    ...trackIds,
  );
  for (const r of rows) out.set(r.track_id, { plays: r.plays, week: r.week ?? 0, lastAt: r.last_at });
  return out;
}

/**
 * The listener's numbers for these artists, from their real Spotify plays: how many times, and where the artist
 * ranks among everyone they listen to ("Sezen Aksu, your 3rd most played, 412 plays"). The radio's milestones.
 */
export async function artistStats(db: SQLiteDatabase, artists: string[]): Promise<{ artist: string; plays: number; rank: number }[]> {
  const rows = await db.getAllAsync<{ a: string; n: number }>(
    // the first credited artist ("Ezhel, Ufo361" counts for Ezhel)
    `SELECT lower(trim(CASE WHEN instr(artist, ',') > 0 THEN substr(artist, 1, instr(artist, ',') - 1) ELSE artist END)) AS a,
            COUNT(*) AS n FROM listens GROUP BY a ORDER BY n DESC`,
  );
  const want = [...new Set(artists.map((x) => x.split(',')[0].trim()))];
  return want
    .map((artist) => {
      const i = rows.findIndex((r) => r.a === artist.toLowerCase());
      return i < 0 ? null : { artist, plays: rows[i].n, rank: i + 1 };
    })
    .filter((x): x is { artist: string; plays: number; rank: number } => !!x && x.plays >= 5);
}

/* ── the weekly listening stats (the Listening page) ── */

type Row = { track_id: string; name: string; artist: string; played_at: number; ms_played: number | null };
const toPlay = (r: Row): Play => ({ trackId: r.track_id, name: r.name, artist: r.artist, playedAt: r.played_at, msPlayed: r.ms_played });
const playsBetween = async (db: SQLiteDatabase, from: number, to: number) =>
  (await db.getAllAsync<Row>('SELECT track_id, name, artist, played_at, ms_played FROM listens WHERE played_at >= ? AND played_at < ? ORDER BY played_at', from, to)).map(toPlay);

/** What's kept about these songs and artists (lengths, covers, years; photos). */
async function knownMeta(db: SQLiteDatabase, trackIds: string[], artists: string[]) {
  const meta = new Map<string, SongMeta>();
  for (let i = 0; i < trackIds.length; i += 500) {
    const part = trackIds.slice(i, i + 500);
    const rows = await db.getAllAsync<{ track_id: string; duration_ms: number | null; image: string | null; album: string | null; year: number | null }>(
      `SELECT * FROM track_meta WHERE track_id IN (${part.map(() => '?').join(',')})`,
      ...part,
    );
    for (const r of rows) meta.set(r.track_id, { durationMs: r.duration_ms, image: r.image, album: r.album, year: r.year });
  }
  const photos = new Map<string, string | null>();
  if (artists.length) {
    const rows = await db.getAllAsync<{ artist: string; image: string | null }>(
      `SELECT * FROM artist_meta WHERE artist IN (${artists.map(() => '?').join(',')})`,
      ...artists,
    );
    for (const r of rows) photos.set(r.artist, r.image);
  }
  return { meta, photos };
}

/** A week's stats (Monday `start`), from what's already known: quick, no network. */
export async function listeningWeek(db: SQLiteDatabase, start: number): Promise<WeekStats> {
  const week = await playsBetween(db, start, start + 7 * 86_400_000);
  const before = await playsBetween(db, start - 7 * 86_400_000, start);
  const knownRows = await db.getAllAsync<{ a: string }>(
    `SELECT DISTINCT lower(trim(CASE WHEN instr(artist, ',') > 0 THEN substr(artist, 1, instr(artist, ',') - 1) ELSE artist END)) AS a
     FROM listens WHERE played_at < ?`,
    start,
  );
  const ids = [...new Set([...week, ...before].map((p) => p.trackId))];
  const names = [...new Set(week.map((p) => mainArtist(p.artist).toLowerCase()))];
  const { meta, photos } = await knownMeta(db, ids, names);
  return weekStats(start, week, before, new Set(knownRows.map((r) => r.a)), meta, photos);
}

/**
 * Looks up what's missing for a week (each song's length, cover and year on Spotify; the top artists' photos on
 * Deezer) and keeps it. True when something new was found (the stats are worth working out again).
 */
export async function fillListeningWeek(db: SQLiteDatabase, start: number): Promise<boolean> {
  const week = await playsBetween(db, start, start + 7 * 86_400_000);
  const ids = [...new Set(week.map((p) => p.trackId))];
  const names = [...new Set(week.map((p) => mainArtist(p.artist)))];
  const { meta, photos } = await knownMeta(db, ids, names.map((n) => n.toLowerCase()));
  let found = false;
  const missing = ids.filter((id) => !meta.has(id));
  if (missing.length && (await spotifyConnected())) {
    const got = await trackDetails(missing);
    await db.withTransactionAsync(async () => {
      for (const t of got)
        await db.runAsync('INSERT OR REPLACE INTO track_meta (track_id, duration_ms, image, album, year) VALUES (?, ?, ?, ?, ?)', t.id, t.durationMs, t.image, t.album, t.year);
    });
    found ||= got.length > 0;
  }
  // photos for the artists that show (the top ten). A real miss (Deezer answered, no photo) is kept, so it isn't
  // asked again every time; a failed lookup (no signal) isn't: it was kept as "no photo" for good, and an
  // artist like Benson Boone stayed a grey circle
  if (await getSetting(db, 'fix.artistPhotos', '') !== '1') {
    await db.runAsync('DELETE FROM artist_meta WHERE image IS NULL'); // the old misses get one more try
    await setSetting(db, 'fix.artistPhotos', '1');
    photos.forEach((v, k) => v === null && photos.delete(k));
  }
  const top = weekStats(start, week, [], new Set(), meta, photos).artists.slice(0, 10);
  for (const a of top.filter((x) => !photos.has(x.name.toLowerCase()))) {
    let hit;
    try {
      hit = await findArtist(a.name);
    } catch {
      continue; // try again next time
    }
    await db.runAsync('INSERT OR REPLACE INTO artist_meta (artist, image) VALUES (?, ?)', a.name.toLowerCase(), hit?.picture ?? null);
    found ||= !!hit?.picture;
  }
  return found;
}

/** The weeks with plays, newest first (up to `max`), with each one's top song: the Past weeks list. */
export async function listeningWeeks(db: SQLiteDatabase, max = 12): Promise<{ start: number; plays: number; top: { name: string; plays: number; image: string | null } | null }[]> {
  const since = weekStart(Date.now()) - (max - 1) * 7 * 86_400_000;
  const rows = await db.getAllAsync<{ track_id: string; name: string; played_at: number; image: string | null }>(
    'SELECT l.track_id, l.name, l.played_at, m.image FROM listens l LEFT JOIN track_meta m ON m.track_id = l.track_id WHERE l.played_at >= ?',
    since,
  );
  const weeks = new Map<number, Map<string, { name: string; plays: number; image: string | null }>>();
  for (const r of rows) {
    const w = weekStart(r.played_at);
    const songs = weeks.get(w) ?? new Map();
    const s = songs.get(r.track_id) ?? { name: cleanTitle(r.name) || r.name, plays: 0, image: r.image };
    s.plays++;
    songs.set(r.track_id, s);
    weeks.set(w, songs);
  }
  return [...weeks]
    .sort((a, b) => b[0] - a[0])
    .map(([start, songs]) => {
      const list = [...songs.values()];
      return { start, plays: list.reduce((n, s) => n + s.plays, 0), top: list.sort((a, b) => b.plays - a.plays)[0] ?? null };
    });
}
