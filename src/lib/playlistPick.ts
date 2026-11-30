import { mainArtist, type DzTrack } from './deezer';
import { bestMatch } from './songText';
import { searchTracks, type Track } from './spotify';

/*
 * A song picked from a Deezer playlist, played on Spotify: the same song found there by title and artist, the
 * version closest in length (bestMatch). A song Spotify doesn't have comes back null and is skipped, so a show
 * never gets a song that can't play.
 */
export async function onSpotify(t: DzTrack): Promise<Track | null> {
  const artist = mainArtist(t.artist);
  for (const q of [`track:${t.title} artist:${artist}`, `${t.title} ${artist}`]) {
    const hit = bestMatch(await searchTracks(q), t.artist, t.seconds);
    if (hit) return hit;
  }
  return null;
}
