/*
 * Your listening, a week at a time (Monday to Sunday), like Spotify's weekly stats but from Lifelog's own history
 * and with Lifelog's own insights (the night shifts, the songs on repeat, the artists new to you). Pure: the plays
 * and what's known about the songs go in, the numbers and the insight cards come out, so it's all tested.
 */

export type Play = { trackId: string; name: string; artist: string; playedAt: number; msPlayed: number | null };
export type SongMeta = { durationMs: number | null; image: string | null; album: string | null; year: number | null };

export type Ranked = { name: string; plays: number; minutes: number; image: string | null };
export type SongRank = Ranked & { trackId: string; artist: string };
export type ArtistRank = Ranked & { change: number | null }; // places up (+) or down (−) since last week; null = new to you

export type Insight =
  | { kind: 'minutes'; minutes: number; images: string[] }
  | { kind: 'plays'; song: SongRank }
  | { kind: 'repeat'; song: SongRank; times: number; at: number } // at: one of that day's plays
  | { kind: 'decade'; decade: number; minutes: number; artists: string[]; images: string[] }
  | { kind: 'streak'; artist: ArtistRank; days: number }
  | { kind: 'combo'; a: ArtistRank; b: ArtistRank; years: [number, number] }
  | { kind: 'new'; artist: ArtistRank }
  | { kind: 'night'; share: number; song: SongRank | null };

export type WeekStats = {
  start: number; // Monday 00:00
  plays: number;
  minutes: number;
  days: number; // days with at least one play
  songs: SongRank[];
  artists: ArtistRank[];
  insights: Insight[];
};

import { cleanTitle } from './songText';

const DAY = 86_400_000;
/** A play without its own length (Spotify's recently played says none): the song's length, else 3.5 minutes. */
const GUESS_MS = 210_000;

/** The first credited artist ("Ezhel, Ufo361" → "Ezhel"): the one a play counts for. */
export const mainArtist = (artist: string) => artist.split(',')[0].trim();

/** Monday 00:00 (local) of the week `t` falls in. */
export function weekStart(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}

/** "Nov 16 – 22", "Oct 26 – Nov 1" (English month names, like the rest of the app). */
export function weekLabel(start: number): string {
  const a = new Date(start);
  const b = new Date(start + 6 * DAY);
  const m = (d: Date) => d.toLocaleString('en', { month: 'short' });
  return a.getMonth() === b.getMonth() ? `${m(a)} ${a.getDate()} – ${b.getDate()}` : `${m(a)} ${a.getDate()} – ${m(b)} ${b.getDate()}`;
}

/**
 * The year a song came out, as far as its release says: none for a remaster (Spotify dates the Black Album's 2021
 * remaster 2021, and The Unforgiven landed in "Deep in the 2020s").
 */
function yearOf(p: Play, meta: Map<string, SongMeta>): number | null {
  const m = meta.get(p.trackId);
  if (!m?.year || /remaster/i.test(`${p.name} ${m.album ?? ''}`)) return null;
  return m.year;
}

const msOf = (p: Play, meta: Map<string, SongMeta>) => p.msPlayed ?? meta.get(p.trackId)?.durationMs ?? GUESS_MS;
/** The local calendar day of `t`, as a day number (for counting days and runs of days). */
const dayOf = (t: number) => Math.floor((t - new Date(t).getTimezoneOffset() * 60_000) / DAY);

function rankSongs(plays: Play[], meta: Map<string, SongMeta>): SongRank[] {
  const by = new Map<string, SongRank>();
  for (const p of plays) {
    const r = by.get(p.trackId) ?? { trackId: p.trackId, name: cleanTitle(p.name) || p.name, artist: p.artist, plays: 0, minutes: 0, image: meta.get(p.trackId)?.image ?? null };
    r.plays++;
    r.minutes += msOf(p, meta) / 60_000;
    by.set(p.trackId, r);
  }
  return [...by.values()].sort((a, b) => b.plays - a.plays || b.minutes - a.minutes);
}

function rankArtists(plays: Play[], meta: Map<string, SongMeta>, photos: Map<string, string | null>): Omit<ArtistRank, 'change'>[] {
  const by = new Map<string, Omit<ArtistRank, 'change'>>();
  for (const p of plays) {
    const name = mainArtist(p.artist);
    const r = by.get(name.toLowerCase()) ?? { name, plays: 0, minutes: 0, image: photos.get(name.toLowerCase()) ?? null };
    r.plays++;
    r.minutes += msOf(p, meta) / 60_000;
    by.set(name.toLowerCase(), r);
  }
  return [...by.values()].sort((a, b) => b.minutes - a.minutes || b.plays - a.plays);
}

/**
 * The week's numbers and insights. `week`: its plays; `before`: the week before (for the ▲▼ and "new to you");
 * `known`: every artist you'd played before this week (lower case); `meta`/`photos`: what's known about the
 * songs and artists.
 */
export function weekStats(
  start: number,
  week: Play[],
  before: Play[],
  known: Set<string>,
  meta: Map<string, SongMeta>,
  photos: Map<string, string | null>,
): WeekStats {
  const songs = rankSongs(week, meta);
  const lastRanks = rankArtists(before, meta, photos).map((a) => a.name.toLowerCase());
  const artists: ArtistRank[] = rankArtists(week, meta, photos).map((a, i) => {
    const was = lastRanks.indexOf(a.name.toLowerCase());
    // not in last week's list: "new" only if you'd never played them before (Pink Floyd showed "New" in the
    // first week Lifelog kept, and when someone came back after a quiet week); otherwise no badge
    const fresh = !known.has(a.name.toLowerCase()) && known.size > 0;
    return { ...a, change: was >= 0 ? was - i : fresh ? null : 0 };
  });
  const minutes = Math.round(week.reduce((n, p) => n + msOf(p, meta), 0) / 60_000);
  const days = new Set(week.map((p) => dayOf(p.playedAt))).size;
  const insights: Insight[] = [];
  if (!week.length) return { start, plays: 0, minutes: 0, days: 0, songs, artists, insights };

  insights.push({ kind: 'minutes', minutes, images: [artists[0]?.image, songs[0]?.image].filter((x): x is string => !!x) });

  // a song played over and over in one day
  const perDay = new Map<string, { n: number; at: number; trackId: string }>();
  for (const p of week) {
    const k = `${p.trackId}|${dayOf(p.playedAt)}`;
    const e = perDay.get(k) ?? { n: 0, at: p.playedAt, trackId: p.trackId };
    e.n++;
    perDay.set(k, e);
  }
  const most = [...perDay.values()].sort((a, b) => b.n - a.n)[0];
  const repeatSong = songs.find((s) => s.trackId === most.trackId);
  if (most.n >= 4 && repeatSong) insights.push({ kind: 'repeat', song: repeatSong, times: most.n, at: most.at });
  else if (songs[0] && songs[0].plays >= 5) insights.push({ kind: 'plays', song: songs[0] });

  // the decade you were deep in (by the songs' release years, a third of your time or more)
  const byDecade = new Map<number, { minutes: number; artists: Map<string, number>; images: Set<string> }>();
  for (const p of week) {
    const y = yearOf(p, meta);
    if (!y) continue;
    const d = Math.floor(y / 10) * 10;
    const e = byDecade.get(d) ?? { minutes: 0, artists: new Map(), images: new Set() };
    e.minutes += msOf(p, meta) / 60_000;
    e.artists.set(mainArtist(p.artist), (e.artists.get(mainArtist(p.artist)) ?? 0) + 1);
    const img = meta.get(p.trackId)?.image;
    if (img) e.images.add(img);
    byDecade.set(d, e);
  }
  const top = [...byDecade].sort((a, b) => b[1].minutes - a[1].minutes)[0];
  if (top && top[1].minutes >= minutes / 3 && top[1].minutes >= 30)
    insights.push({
      kind: 'decade',
      decade: top[0],
      minutes: Math.round(top[1].minutes),
      artists: [...top[1].artists].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([a]) => a),
      images: [...top[1].images].slice(0, 6),
    });

  // an artist on every day in a row (the longest run, 3 days or more)
  let best: { artist: ArtistRank; days: number } | null = null;
  for (const a of artists.slice(0, 10)) {
    const ds = [...new Set(week.filter((p) => mainArtist(p.artist).toLowerCase() === a.name.toLowerCase()).map((p) => dayOf(p.playedAt)))].sort((x, y) => x - y);
    let run = 1;
    let longest = 1;
    for (let i = 1; i < ds.length; i++) longest = Math.max(longest, (run = ds[i] === ds[i - 1] + 1 ? run + 1 : 1));
    if (ds.length && longest >= 3 && (!best || longest > best.days)) best = { artist: a, days: longest };
  }
  if (best) insights.push({ kind: 'streak', ...best });

  // two of your top artists from far-apart eras (their songs' typical year, 20+ years between)
  const eraOf = (a: ArtistRank) => {
    const ys = week.filter((p) => mainArtist(p.artist).toLowerCase() === a.name.toLowerCase()).map((p) => yearOf(p, meta)).filter((y): y is number => !!y);
    return ys.length ? ys.sort((x, y) => x - y)[Math.floor(ys.length / 2)] : null;
  };
  const eras = artists.slice(0, 8).map((a) => [a, eraOf(a)] as const).filter((x): x is readonly [ArtistRank, number] => x[1] !== null);
  let combo: { a: ArtistRank; b: ArtistRank; years: [number, number] } | null = null;
  for (const [a, ya] of eras)
    for (const [b, yb] of eras)
      if (ya < yb - 19 && (!combo || yb - ya > combo.years[1] - combo.years[0])) combo = { a, b, years: [ya, yb] };
  if (combo) insights.push({ kind: 'combo', ...combo });

  // an artist in your top 10 you'd never played before this week
  const fresh = artists.slice(0, 10).find((a) => a.change === null && a.plays >= 3); // new to you (the badge's rule: not in the first week kept)
  if (fresh) insights.push({ kind: 'new', artist: fresh });

  // after midnight (the night shifts, the sleepless nights): a fifth of your plays or more
  const night = week.filter((p) => new Date(p.playedAt).getHours() < 5);
  if (night.length >= 5 && night.length / week.length >= 0.2)
    insights.push({ kind: 'night', share: Math.round((night.length / week.length) * 100), song: rankSongs(night, meta)[0] ?? null });

  return { start, plays: week.length, minutes, days, songs, artists, insights };
}
