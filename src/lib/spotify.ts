import { fetch } from 'expo/fetch';
import * as AuthSession from 'expo-auth-session';
import * as SecureStore from 'expo-secure-store';
import type { SQLiteDatabase } from 'expo-sqlite';
import { AppState, Linking } from 'react-native';
import type { Tool } from './chat';
import { getSetting, setSetting } from './db';
import { SpotifyRemote } from '../../modules/spotify-remote';
import { waitMs } from './heartbeat';

/*
 * Spotify, with no server: you register your own Spotify app (Development Mode, free,
 * needs Premium) and paste its Client ID. Login is OAuth with PKCE, so there's no secret.
 * Tokens live in the Android keystore. Playback happens in the Spotify app on the phone;
 * Lifelog only presses its buttons (Spotify never gives apps the audio).
 */

const discovery = {
  authorizationEndpoint: 'https://accounts.spotify.com/authorize',
  tokenEndpoint: 'https://accounts.spotify.com/api/token',
};
const API = 'https://api.spotify.com/v1';
// Spotify rejects plain custom schemes more and more; a reverse-domain one is what its docs show
export const SPOTIFY_REDIRECT = 'dev.arda.lifelog://spotify-auth';
const SCOPES = [
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-read-currently-playing',
  'user-read-recently-played',
  'user-top-read',
  'playlist-modify-private',
  'user-library-read', // your Liked Songs, as favourites for the radio
  'user-read-private', // your country: songs are looked up in the catalogue you can actually play
];
const CLIENT_KEY = 'spotify.clientId';
const TOKENS_KEY = 'spotify.tokens';

/** requested: you added it yourself (on the review list, or as a live request): the hosts make a moment of it. */
/** requested: you added it yourself. spare: it filled in for a song you removed from the list. */
export type Track = {
  id: string;
  uri: string;
  name: string;
  artist: string;
  image: string | null;
  durationMs: number;
  requested?: boolean;
  spare?: boolean;
};
type Tokens = { access: string; refresh: string | null; expiresAt: number };

export class SpotifyError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export const getSpotifyClientId = () => SecureStore.getItemAsync(CLIENT_KEY);

export async function setSpotifyClientId(id: string): Promise<void> {
  const v = id.trim();
  if (v) await SecureStore.setItemAsync(CLIENT_KEY, v);
  else await SecureStore.deleteItemAsync(CLIENT_KEY);
}

// kept in memory after the first read: a lock-screen ⏸ has to reach Spotify at once, before Android
// freezes the app (the silent keep-alive stops with it), and every SecureStore read was one more wait
let tokenCache: Tokens | null | undefined;
async function loadTokens(): Promise<Tokens | null> {
  if (tokenCache !== undefined) return tokenCache;
  const raw = await SecureStore.getItemAsync(TOKENS_KEY);
  tokenCache = raw ? (JSON.parse(raw) as Tokens) : null;
  return tokenCache;
}

const saveTokens = (t: AuthSession.TokenResponse, previousRefresh: string | null = null) => {
  tokenCache = {
    access: t.accessToken,
    refresh: t.refreshToken ?? previousRefresh, // Spotify may or may not rotate it
    expiresAt: Date.now() + (t.expiresIn ?? 3600) * 1000,
  } satisfies Tokens;
  return SecureStore.setItemAsync(TOKENS_KEY, JSON.stringify(tokenCache));
};

export const spotifyConnected = async () => !!(await loadTokens());

export async function disconnectSpotify(): Promise<void> {
  tokenCache = null;
  market = null;
  await SecureStore.deleteItemAsync(TOKENS_KEY);
}

/** Opens Spotify's login in a browser tab and keeps the tokens. Returns false if you cancelled. */
export async function connectSpotify(): Promise<boolean> {
  const clientId = await getSpotifyClientId();
  if (!clientId) throw new Error('Paste your Spotify Client ID first.');
  const request = new AuthSession.AuthRequest({ clientId, scopes: SCOPES, redirectUri: SPOTIFY_REDIRECT, usePKCE: true });
  const result = await request.promptAsync(discovery);
  if (result.type === 'error') throw new Error(result.error?.message ?? result.params.error ?? 'Spotify login failed.');
  if (result.type !== 'success') return false;
  const tokens = await AuthSession.exchangeCodeAsync(
    {
      clientId,
      code: result.params.code,
      redirectUri: SPOTIFY_REDIRECT,
      extraParams: { code_verifier: request.codeVerifier ?? '' },
    },
    discovery,
  );
  await saveTokens(tokens);
  market = null; // a new login may know your country now
  return true;
}

let refreshing: Promise<string> | null = null;

async function accessToken(force = false): Promise<string> {
  const t = await loadTokens();
  if (!t) throw new SpotifyError(401, 'Spotify is not connected. Settings → Spotify.');
  if (!force && t.expiresAt - 60_000 > Date.now()) return t.access;
  // One refresh at a time: Radar, the radio and the friend often ask together, and Spotify may
  // rotate the refresh token, so a second refresh with the old one failed ("artists didn't load").
  refreshing ??= (async () => {
    const clientId = await getSpotifyClientId();
    if (!clientId || !t.refresh) throw new SpotifyError(401, 'Spotify login expired. Connect again in Settings.');
    const fresh = await AuthSession.refreshAsync({ clientId, refreshToken: t.refresh }, discovery);
    await saveTokens(fresh, t.refresh);
    return fresh.accessToken;
  })().finally(() => (refreshing = null));
  return refreshing;
}

/** One Web API call. Refreshes the login once on 401. Returns null for "204 No Content". */
async function api<T>(path: string, init: { method?: string; body?: unknown } = {}, retried = false): Promise<T | null> {
  const res = await fetch(`${API}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${await accessToken(retried)}`,
      ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  if (res.status === 401 && !retried) return api(path, init, true);
  if (res.status === 204 || res.status === 202) return null;
  const text = await res.text();
  if (!res.ok) {
    let msg = text.slice(0, 200);
    try {
      msg = JSON.parse(text)?.error?.message ?? msg;
    } catch {}
    throw new SpotifyError(res.status, `Spotify ${res.status}: ${msg}`);
  }
  return text ? (JSON.parse(text) as T) : null;
}

type ApiTrack = {
  id: string;
  uri: string;
  name: string;
  duration_ms: number;
  artists: { name: string }[];
  album?: { name?: string; release_date?: string; images?: { url: string; width?: number }[] };
  /** only with ?market=…: false when the song can't be played in your country (Spotify shows it, but won't play it) */
  is_playable?: boolean;
};
/**
 * Every song lookup asks for YOUR country's catalogue (market=TR): Spotify then hands back the version you
 * can play (another release of the same song, if needed) and marks the rest unplayable. Without it, James
 * Blunt's "I'll Be Your Man" came back in a version that won't play in Turkey ("Spotify didn't start the song").
 * The country comes from your Spotify account, which needs the user-read-private permission: logins from
 * before it don't have it, and "market=from_token" then made EVERY song unplayable ("Couldn't find those
 * songs on Spotify"). So: no country known → no market, songs looked up as before (reconnect to get it).
 */
// Spotify's development-mode apps may leave the country out of /me even with the permission (Arda reconnected
// and it was still missing), so the phone's own country is the fallback: its time zone (Europe/Istanbul → TR),
// else the region in its language setting ("tr-TR"; "en-US" on a phone set to English says little, so last).
const ZONES: Record<string, string> = {
  'Europe/Istanbul': 'TR', 'Europe/London': 'GB', 'Europe/Berlin': 'DE', 'Europe/Paris': 'FR', 'Europe/Amsterdam': 'NL',
  'Europe/Madrid': 'ES', 'Europe/Rome': 'IT', 'Europe/Athens': 'GR', 'Europe/Sofia': 'BG', 'Asia/Nicosia': 'CY',
  'America/New_York': 'US', 'America/Chicago': 'US', 'America/Denver': 'US', 'America/Los_Angeles': 'US',
};
function phoneCountry(): string | null {
  try {
    const o = Intl.DateTimeFormat().resolvedOptions();
    return ZONES[o.timeZone] ?? o.locale?.match(/-([A-Z]{2})\b/)?.[1] ?? null;
  } catch {
    return null;
  }
}
export type Market = { country: string | null; from: 'spotify' | 'phone' | null };
let market: Promise<Market> | null = null;
/** Which country's catalogue songs are looked up in, and where that came from. */
export const spotifyMarket = (): Promise<Market> =>
  (market ??= api<{ country?: string }>('/me')
    .then((me): Market => {
      if (me?.country && /^[A-Z]{2}$/.test(me.country)) return { country: me.country, from: 'spotify' };
      const c = phoneCountry();
      return { country: c, from: c ? 'phone' : null };
    })
    .catch((): Market => {
      market = null; // offline or a hiccup: ask again next time
      const c = phoneCountry();
      return { country: c, from: c ? 'phone' : null };
    }));
const marketParam = async (): Promise<string> => {
  const m = await spotifyMarket();
  return m.country ? `market=${m.country}&` : '';
};
const playable = (t: ApiTrack | null | undefined): t is ApiTrack => !!t?.uri?.startsWith('spotify:track:') && t.is_playable !== false;
const toTrack = (t: ApiTrack): Track => ({
  id: t.id,
  uri: t.uri,
  name: t.name,
  artist: t.artists.map((a) => a.name).join(', '),
  image: t.album?.images?.[t.album.images.length > 1 ? 1 : 0]?.url ?? null,
  durationMs: t.duration_ms,
});

export async function spotifyName(): Promise<string> {
  return (await api<{ display_name?: string; id: string }>('/me'))?.display_name ?? 'you';
}

/** Best match for "title" by "artist" (or a free-text query). */
export async function findTrack(title: string, artist = ''): Promise<Track | null> {
  const exact = artist ? `track:${title} artist:${artist}` : title;
  for (const q of [exact, `${title} ${artist}`.trim()]) {
    const res = await api<{ tracks: { items: ApiTrack[] } }>(`/search?type=track&limit=5&${await marketParam()}q=${encodeURIComponent(q)}`);
    const t = res?.tracks.items.find(playable); // the best match you can actually play
    if (t) return toTrack(t);
  }
  return null;
}

/**
 * Songs for a search box: up to 10 (Spotify's limit since 2026). A pasted Spotify link
 * (open.spotify.com/track/… or spotify:track:…) gives that exact song.
 */
export async function searchTracks(query: string): Promise<Track[]> {
  const q = query.trim();
  if (!q) return [];
  const link = q.match(/(?:open\.spotify\.com\/(?:intl-\w+\/)?track\/|spotify:track:)([A-Za-z0-9]+)/);
  if (link) {
    const t = await getTrack(link[1]);
    return t ? [t] : [];
  }
  const res = await api<{ tracks: { items: ApiTrack[] } }>(`/search?type=track&limit=10&${await marketParam()}q=${encodeURIComponent(q)}`);
  return (res?.tracks.items ?? []).filter(playable).map(toTrack);
}

export async function getTrack(id: string): Promise<Track | null> {
  const t = await api<ApiTrack>(`/tracks/${encodeURIComponent(id)}?${await marketParam()}`);
  return t ? toTrack(t) : null;
}

export type TrackDetails = { id: string; durationMs: number | null; image: string | null; album: string | null; year: number | null };

/**
 * Length, cover, album and year of these songs (the listening stats). Asks for 50 at a time; if Spotify refuses
 * that (development-mode apps lose endpoints now and then), one by one. Missing songs are left out.
 */
export async function trackDetails(ids: string[]): Promise<TrackDetails[]> {
  const of = (t: ApiTrack): TrackDetails => {
    const imgs = [...(t.album?.images ?? [])].sort((x, y) => (x.width ?? 0) - (y.width ?? 0));
    const year = Number(t.album?.release_date?.slice(0, 4));
    return {
      id: t.id,
      durationMs: t.duration_ms ?? null,
      image: imgs.find((i) => (i.width ?? 0) >= 280)?.url ?? imgs.at(-1)?.url ?? null,
      album: t.album?.name ?? null,
      year: Number.isInteger(year) && year > 1900 ? year : null,
    };
  };
  const out: TrackDetails[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const part = ids.slice(i, i + 50);
    let batch: { tracks?: (ApiTrack | null)[] } | null = null;
    try {
      batch = await api<{ tracks?: (ApiTrack | null)[] }>(`/tracks?ids=${part.map(encodeURIComponent).join(',')}`);
    } catch {}
    if (batch?.tracks) {
      for (const t of batch.tracks) if (t) out.push(of(t));
      continue;
    }
    for (const id of part) {
      try {
        const t = await api<ApiTrack>(`/tracks/${encodeURIComponent(id)}`);
        if (t) out.push(of(t));
      } catch {}
    }
  }
  return out;
}

/** Can this song be played in your country? null when Spotify couldn't be asked. */
export async function isPlayable(id: string): Promise<boolean | null> {
  try {
    const t = await api<ApiTrack>(`/tracks/${encodeURIComponent(id)}?${await marketParam()}`);
    return t ? t.is_playable !== false : null;
  } catch {
    return null;
  }
}

type Device = { id: string; name: string; type: string; is_active: boolean; is_restricted?: boolean };
let lastDevice: string | null = null; // the phone's Spotify, once we've seen it

async function listDevices(): Promise<Device[]> {
  return (await api<{ devices: Device[] }>('/me/player/devices'))?.devices ?? [];
}

/** Devices that accept remote commands (Spotify marks some as restricted). */
const usable = (list: Device[]) => list.filter((d) => !d.is_restricted);

// the phone first (the radio lives on the phone), even if a computer or speaker is the active one
const pickDevice = (all: Device[]) => {
  const list = usable(all);
  return (
  list.find((d) => d.type === 'Smartphone' && d.is_active) ??
  list.find((d) => d.type === 'Smartphone') ??
  list.find((d) => d.is_active) ??
  list[0] ??
  null
  );
};

/**
 * Finds a Spotify device to play on. Spotify on a phone only counts as a device once it
 * has played something, so when none is awake and Lifelog is on screen (Android doesn't let a
 * background app open other apps), it opens `startWith` (a track) in the Spotify app, which
 * starts playing it, waits up to ~15 s for the phone to show up, then pauses it again so the
 * hosts can talk first.
 */
export async function wakeSpotify(startWith?: string): Promise<string | null> {
  const found = pickDevice(await listDevices().catch(() => []));
  if (found) return (lastDevice = found.id);
  if (AppState.currentState !== 'active') return lastDevice;
  await Linking.openURL(startWith ?? 'spotify:').catch(() => {});
  for (let k = 0; k < 10; k++) {
    await waitMs(1500);
    const d = pickDevice(await listDevices().catch(() => []));
    if (d) {
      lastDevice = d.id;
      if (startWith) await api('/me/player/pause', { method: 'PUT' }).catch(() => {});
      return d.id;
    }
  }
  return null;
}

/** Makes `device` the one Spotify plays on (it may be listed but not active). */
export const transferTo = (device: string) =>
  api('/me/player', { method: 'PUT', body: { device_ids: [device], play: false } }).catch(() => {});

/**
 * Plays tracks (in order, as a queue) in the Spotify app. First the plain way (whatever device
 * Spotify has active), which is what worked reliably. If Spotify says there's no active device,
 * finds the phone, moves playback to it and tries again; as a last resort (only possible while
 * Lifelog is on screen) opens the first track in Spotify.
 */
export async function playTracks(uris: string[]): Promise<void> {
  own();
  // the direct line first: the Spotify app on this phone plays it, no servers in between
  if (await remoteReady()) {
    await SpotifyRemote!.switchToPhone().catch(() => {});
    await SpotifyRemote!.play(uris[0]);
    return;
  }
  const play = (device: string | null) =>
    api(`/me/player/play${device ? `?device_id=${device}` : ''}`, { method: 'PUT', body: { uris } });
  try {
    await play(null);
    return;
  } catch (e) {
    if (!(e instanceof SpotifyError) || (e.status !== 404 && e.status !== 502)) throw e;
  }
  const listed = pickDevice(await listDevices().catch(() => []));
  if (listed) {
    lastDevice = listed.id;
    await transferTo(listed.id);
    await waitMs(800);
    await play(listed.id);
    return;
  }
  const device = await wakeSpotify(uris[0]);
  if (!device) throw new SpotifyError(404, 'Spotify is asleep on your phone. Play any song in Spotify for a second, come back and tap ▶.');
  await play(device);
}

/** Moves playback to the phone's Spotify (if we know it), for a second try. */
export async function nudgeSpotify(): Promise<void> {
  const d = pickDevice(await listDevices().catch(() => []));
  if (!d) return;
  lastDevice = d.id;
  await transferTo(d.id);
}

/** Settings → Spotify → Test: plays a song the same way the radio does, then reports. */
export async function testPlayback(): Promise<string> {
  const t = await findTrack('Nightcall', 'Kavinsky');
  if (!t) throw new Error('Search works, but the test song wasn\'t found.');
  await playTracks([t.uri]);
  for (let k = 0; k < 5; k++) {
    await waitMs(2000);
    const p = await playbackState().catch(() => null);
    if (p?.isPlaying && sameTrack(p.track, t)) return `It works: "${t.name}" is playing. ${await spotifyReport()}`;
  }
  throw new Error(`Spotify accepted the command but isn't playing. ${await spotifyReport()}`);
}

/** What Spotify reports right now, in one line, for error messages: "where" and "what". */
export async function spotifyReport(): Promise<string> {
  const [devices, p] = await Promise.all([
    listDevices().catch(() => [] as Device[]),
    api<{ is_playing: boolean; device?: { name: string }; item?: { name: string } | null }>('/me/player').catch(() => null),
  ]);
  const where = devices.length
    ? devices.map((d) => `${d.name} (${d.type}${d.is_active ? ', active' : ''}${d.is_restricted ? ', restricted' : ''})`).join(', ')
    : 'no devices';
  const what = p ? `${p.is_playing ? 'playing' : 'paused'} "${p.item?.name ?? '?'}" on ${p.device?.name ?? '?'}` : 'nothing loaded';
  const direct = SpotifyRemote
    ? SpotifyRemote.isConnected()
      ? 'Direct line to the Spotify app: connected.'
      : `Direct line to the Spotify app: not connected${lastRemoteError ? ` (${lastRemoteError})` : ''}.`
    : 'Direct line: not in this build.';
  return `${direct} Spotify sees: ${where}. Player: ${what}.`;
}

/** The same song? Spotify sometimes plays an equivalent track with a different id. */
export const sameTrack = (a: Pick<Track, 'uri' | 'name' | 'artist'> | null | undefined, b: Pick<Track, 'uri' | 'name' | 'artist'>) =>
  !!a &&
  (a.uri === b.uri ||
    (a.name.toLocaleLowerCase('tr') === b.name.toLocaleLowerCase('tr') &&
      a.artist.split(',')[0].trim().toLocaleLowerCase('tr') === b.artist.split(',')[0].trim().toLocaleLowerCase('tr')));

// ── on the phone itself: the Spotify App Remote SDK (modules/spotify-remote) ──
// Spotify's servers accepted "play" for the phone and then nothing happened, so playback goes
// straight to the Spotify app when it can. The Web API stays as the fallback.

/**
 * Connects to the Spotify app on this phone. The first time, Spotify shows its own "allow
 * Lifelog to control Spotify" screen (needs Lifelog on screen). Returns false if it can't.
 */
export async function remoteReady(showAuth = AppState.currentState === 'active'): Promise<boolean> {
  if (!SpotifyRemote) return false;
  if (SpotifyRemote.isConnected()) return true;
  const clientId = await getSpotifyClientId();
  if (!clientId) return false;
  try {
    lastRemoteError = null;
    return await SpotifyRemote.connect(clientId, SPOTIFY_REDIRECT, showAuth);
  } catch (e) {
    lastRemoteError = e instanceof Error ? e.message : String(e);
    return false;
  }
}
let lastRemoteError: string | null = null;

/*
 * Lifelog's own commands to Spotify (play, pause, resume, seek), timed: the radio follows a pause you make in
 * Spotify (its app, the lock screen, headphones), and must not mistake its own pause before a talk for yours.
 */
let ownAt = 0;
const own = () => void (ownAt = Date.now());
/** How long since Lifelog last told Spotify to play, pause, resume or seek. */
export const sinceOwnCommand = () => Date.now() - ownAt;

export async function pausePlayback(): Promise<void> {
  own();
  // no reconnecting first: a pause must go out right away (a lock-screen ⏸ freezes the app soon after),
  // so it's the connected remote, else the Web API
  if (SpotifyRemote?.isConnected()) return void (await SpotifyRemote.pause());
  try {
    await api('/me/player/pause', { method: 'PUT' });
  } catch (e) {
    // already paused or stopped (the show's last song ended on its own): Spotify answers 403 "Restriction
    // violated", but it's quiet, which is all a pause wants (it showed as an error under a finished show)
    if (e instanceof SpotifyError && e.status === 403) return;
    throw e;
  }
}

/** Repeat off: the radio decides what comes after a song. With repeat on, a song whose end the radio missed
 * (screen off) played again from the start. */
export async function repeatOff(): Promise<void> {
  await api('/me/player/repeat?state=off', { method: 'PUT' });
}

export async function resumePlayback(): Promise<void> {
  own();
  if (await remoteReady(false)) return void (await SpotifyRemote!.resume());
  await api('/me/player/play', { method: 'PUT' });
}

/** Jumps to a spot in the song that's playing (the progress bar). */
export async function seekTo(ms: number): Promise<void> {
  own();
  if ((await remoteReady(false)) && typeof SpotifyRemote!.seekTo === 'function') return void (await SpotifyRemote!.seekTo(ms));
  await api(`/me/player/seek?position_ms=${Math.max(0, Math.round(ms))}`, { method: 'PUT' });
}

export type Playback = { isPlaying: boolean; progressMs: number; track: Track | null };

export async function playbackState(): Promise<Playback | null> {
  if (await remoteReady(false)) {
    const r = await SpotifyRemote!.getState().catch(() => null);
    if (r) {
      const track =
        r.uri?.startsWith('spotify:track:') && r.name
          ? { id: r.uri.slice('spotify:track:'.length), uri: r.uri, name: r.name, artist: r.artist ?? '', image: null, durationMs: r.durationMs }
          : null;
      return { isPlaying: !r.paused, progressMs: r.positionMs, track };
    }
  }
  const p = await api<{ is_playing: boolean; progress_ms: number | null; item: ApiTrack | null }>('/me/player');
  if (!p) return null;
  return { isPlaying: p.is_playing, progressMs: p.progress_ms ?? 0, track: p.item?.uri?.startsWith('spotify:track:') ? toTrack(p.item) : null };
}

/** What you're listening to now, or what you played in the last 30 minutes. */
export async function currentSong(): Promise<Track | null> {
  const now = await api<{ item: ApiTrack | null }>('/me/player/currently-playing');
  if (now?.item?.uri?.startsWith('spotify:track:')) return toTrack(now.item);
  const recent = await api<{ items: { track: ApiTrack; played_at: string }[] }>('/me/player/recently-played?limit=1');
  const last = recent?.items[0];
  return last && Date.now() - Date.parse(last.played_at) < 30 * 60_000 ? toTrack(last.track) : null;
}

/** Your last plays (up to 50, newest first), after `afterMs` when given: Lifelog keeps its own history from these. */
export async function recentlyPlayed(afterMs = 0): Promise<{ track: Track; playedAt: number }[]> {
  const r = await api<{ items: { track: ApiTrack; played_at: string }[] }>(`/me/player/recently-played?limit=50${afterMs ? `&after=${afterMs}` : ''}`);
  return (r?.items ?? []).filter((i) => i.track?.uri?.startsWith('spotify:track:')).map((i) => ({ track: toTrack(i.track), playedAt: Date.parse(i.played_at) }));
}

/** Saves tracks as a private playlist and returns its link. */
/** A new private playlist in your Spotify: its id and its link. */
export async function createPlaylist(name: string, description: string): Promise<{ id: string; url: string }> {
  const pl = await api<{ id: string; external_urls: { spotify: string } }>('/me/playlists', {
    method: 'POST',
    body: { name, description, public: false },
  });
  if (!pl) throw new Error('Spotify did not create the playlist.');
  return { id: pl.id, url: pl.external_urls.spotify };
}

/** Adds songs to the end of a playlist (100 a request, Spotify's most). */
export async function addToPlaylist(id: string, uris: string[]): Promise<void> {
  for (let i = 0; i < uris.length; i += 100) await api(`/playlists/${id}/items`, { method: 'POST', body: { uris: uris.slice(i, i + 100) } });
}

export async function savePlaylist(name: string, description: string, uris: string[]): Promise<string> {
  const pl = await createPlaylist(name, description);
  await addToPlaylist(pl.id, uris);
  return pl.url;
}

export type TopArtist = { name: string; image: string | null };

let asking: Promise<TopArtist[]> | null = null;

/**
 * Your top Spotify artists with their photos (refreshed once a day): the friend's sense of your taste,
 * and Radar's Music topic follows their new releases. Empty if Spotify isn't connected.
 */
export async function topArtists(db: SQLiteDatabase): Promise<TopArtist[]> {
  if (!(await spotifyConnected())) return [];
  const today = new Date().toDateString();
  let cached: { day?: string; artists?: TopArtist[] } = {};
  try {
    cached = JSON.parse(await getSetting(db, 'spotify.topArtists', '{}'));
  } catch {}
  if (cached.day === today && cached.artists?.length) return cached.artists;
  // one request for everyone who asks at the same moment (Radar's tabs and its refresh do)
  asking ??= (async () => {
    const res = await api<{ items: { name: string; images?: { url: string; width?: number }[] }[] }>('/me/top/artists?limit=20&time_range=medium_term');
    // the smallest picture that's still sharp in a round 64 px avatar
    const pic = (imgs?: { url: string; width?: number }[]) => [...(imgs ?? [])].sort((x, y) => (x.width ?? 0) - (y.width ?? 0)).find((i) => (i.width ?? 0) >= 160)?.url ?? imgs?.[0]?.url ?? null;
    const artists = res?.items.map((a) => ({ name: a.name, image: pic(a.images) })) ?? [];
    if (artists.length) await setSetting(db, 'spotify.topArtists', JSON.stringify({ day: today, artists }));
    return artists;
  })().finally(() => (asking = null));
  try {
    const fresh = await asking;
    if (fresh.length) return fresh;
  } catch {}
  // Spotify didn't answer (or answered empty): yesterday's list beats no artists at all
  return cached.artists ?? [];
}

const isrcs = new Map<string, Promise<string | null>>();

/**
 * A track's ISRC (the recording's world-wide code): Deezer finds the exact same recording by it,
 * where a search by name missed Turkish songs. Cached; null when Spotify doesn't say.
 */
export function isrcOf(trackId: string): Promise<string | null> {
  if (!isrcs.has(trackId)) {
    const p = api<{ external_ids?: { isrc?: string } }>(`/tracks/${encodeURIComponent(trackId)}`)
      .then((t) => t?.external_ids?.isrc?.toUpperCase() ?? null)
      .catch(() => null);
    isrcs.set(trackId, p);
    if (isrcs.size > 200) isrcs.delete(isrcs.keys().next().value!);
  }
  return isrcs.get(trackId)!;
}

/** Just the names (the friend's prompt): the 15 you listen to most. */
export async function musicTaste(db: SQLiteDatabase): Promise<string[]> {
  return (await topArtists(db)).slice(0, 15).map((a) => a.name);
}

/**
 * Your Spotify Liked Songs (newest 200), refreshed once a day. Empty if Spotify isn't connected,
 * or if it was connected before Liked Songs access existed (connect again in Settings).
 */
export async function spotifyLikedSongs(db: SQLiteDatabase): Promise<Track[]> {
  if (!(await spotifyConnected())) return [];
  const today = new Date().toDateString();
  try {
    const cached = JSON.parse(await getSetting(db, 'spotify.liked', '{}')) as { day?: string; songs?: Track[] };
    if (cached.day === today && cached.songs) return cached.songs;
    const songs: Track[] = [];
    for (let offset = 0; offset < 200; offset += 50) {
      const page = await api<{ items: { track: ApiTrack | null }[]; next: string | null }>(`/me/tracks?${await marketParam()}limit=50&offset=${offset}`);
      for (const it of page?.items ?? []) if (playable(it.track)) songs.push(toTrack(it.track));
      if (!page?.next) break;
    }
    await setSetting(db, 'spotify.liked', JSON.stringify({ day: today, songs }));
    await setSetting(db, 'spotify.likedAccess', '1');
    return songs;
  } catch (e) {
    if (e instanceof SpotifyError && (e.status === 401 || e.status === 403)) await setSetting(db, 'spotify.likedAccess', '0');
    return [];
  }
}

/** False when the saved Spotify login predates Liked Songs access (connect again to grant it). */
export const likedAccess = async (db: SQLiteDatabase) => (await getSetting(db, 'spotify.likedAccess', '1')) === '1';

/** Parses "Title - Artist" lines (what the AI writes) into search pairs. */
export function parseSongLines(text: string): { title: string; artist: string }[] {
  return text
    .split('\n')
    .map((l) => l.replace(/^\s*(?:\d+[.)]\s+|[-*•]\s+)/, '').trim()) // list markers, not a song called "22"
    .filter(Boolean)
    .map((l) => {
      const [title, ...rest] = l.split(/\s+[-–—]\s+/);
      return { title: title.trim().replace(/^["“]|["”]$/g, ''), artist: rest.join(' - ').trim() };
    })
    .filter((s) => s.title);
}

/** A link the chat turns into a ▶ button. */
export const playLink = (t: Track) => `lifelog://play/${t.id}`;

/** Lets the friend turn song ideas into real, playable Spotify tracks. */
export function songsTool(): Tool {
  return {
    name: 'find_songs',
    description:
      'Find songs on Spotify so the user can play them with one tap. Returns each match with a lifelog://play link ' +
      'to copy into your reply exactly, on its own line.',
    parameters: {
      type: 'object',
      properties: { songs: { type: 'string', description: 'One song per line, as "Title - Artist". Up to 8.' } },
      required: ['songs'],
    },
    run: async (args) => {
      const wanted = parseSongLines(String(args.songs ?? '')).slice(0, 8);
      const lines: string[] = [];
      for (const s of wanted) {
        const t = await findTrack(s.title, s.artist).catch(() => null);
        lines.push(t ? `${t.name} - ${t.artist}\n${playLink(t)}` : `${s.title}: not on Spotify`);
      }
      return lines.join('\n\n') || 'No songs given.';
    },
  };
}
