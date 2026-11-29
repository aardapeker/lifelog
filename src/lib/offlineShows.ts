import type { SQLiteDatabase } from 'expo-sqlite';
import { Linking } from 'react-native';
import { getSetting, setSetting } from './db';
import { addToPlaylist, createPlaylist, SpotifyError } from './spotify';

/*
 * Saved shows in airplane mode. The hosts' voices of a kept show are already on the phone; the songs play in the
 * Spotify app, which can't play them offline unless Spotify itself has downloaded them (Lifelog never downloads
 * Spotify's music). So: ONE playlist in your Spotify, "Lifelog · Offline shows", gets every offline show's songs;
 * you tap Download on it in Spotify once, and Spotify keeps downloading what's added to it later. The radio talks
 * to the Spotify app on the phone directly, so with the songs downloaded the show plays without internet.
 */

export const OFFLINE_PLAYLIST = 'Lifelog · Offline shows';
const KEY = 'radio.offline';

type OfflineState = { playlist: string | null; uris: string[]; shows: string[] };

export async function offlineState(db: SQLiteDatabase): Promise<OfflineState> {
  try {
    const s = JSON.parse(await getSetting(db, KEY, '{}'));
    return { playlist: s.playlist ?? null, uris: s.uris ?? [], shows: s.shows ?? [] };
  } catch {
    return { playlist: null, uris: [], shows: [] };
  }
}

/** The songs not yet in the playlist (each once). */
export const missingSongs = (inPlaylist: string[], show: string[]) => [...new Set(show)].filter((u) => !inPlaylist.includes(u));

/**
 * Puts a show's songs in the offline playlist (making it the first time, or again if it was deleted in Spotify).
 * `fresh`: the playlist is new, so it still needs its one Download tap in Spotify.
 */
export async function makeOffline(db: SQLiteDatabase, showId: string, uris: string[]): Promise<{ fresh: boolean; added: number; playlist: string }> {
  const st = await offlineState(db);
  let fresh = false;
  const create = async () => {
    const pl = await createPlaylist(OFFLINE_PLAYLIST, 'Songs of the Lifelog Radio shows you keep for offline. Download this playlist once; new ones download by themselves.');
    st.playlist = pl.id;
    fresh = true;
  };
  if (!st.playlist) await create();
  const add = missingSongs(st.uris, uris);
  if (add.length) {
    try {
      await addToPlaylist(st.playlist!, add);
    } catch (e) {
      // deleted (or unfollowed) in Spotify: a new one, with every offline show's songs again
      if (!(e instanceof SpotifyError) || (e.status !== 404 && e.status !== 403)) throw e;
      await create();
      await addToPlaylist(st.playlist!, [...st.uris, ...add]);
    }
  }
  st.uris.push(...add);
  if (!st.shows.includes(showId)) st.shows.push(showId);
  await setSetting(db, KEY, JSON.stringify(st));
  return { fresh, added: add.length, playlist: st.playlist! };
}

/** Opens the offline playlist in the Spotify app (the web page if the app won't open it). */
export function openOfflinePlaylist(id: string) {
  Linking.openURL(`spotify:playlist:${id}`).catch(() => Linking.openURL(`https://open.spotify.com/playlist/${id}`).catch(() => {}));
}
