import { castOf, type Show } from './radio';
import { keepSample, playable, showVoiceFile, synthesize, type SpokenLine } from './tts';

/*
 * A show's voices, talk by talk. They're made while the show plays (two talks ahead), and a slow patch of
 * internet can leave gaps: these say which talks of a saved show have their voice on the phone, and make only
 * the missing ones. Talk i is the one before song i; i = slots.length is the goodbye.
 */

/** What's said at talk i, with the ad break's jingle or the news sting in front (like on real radio). */
export function talkLines(s: Show, i: number): SpokenLine[] | null {
  const said = i === s.slots.length ? s.outro : s.slots[i]?.talk;
  if (!said?.length) return null;
  const opener = ({ Commercial: 'jingle', News: 'news' } as Record<string, string>)[s.slots[i]?.label ?? ''];
  return opener && !said[0].text.includes(`<sfx:${opener}>`) ? [{ ...said[0], text: `<sfx:${opener}> ${said[0].text}` }, ...said.slice(1)] : said;
}

/** The talks a show has (a song with nothing said before it has none). */
export const talkIndexes = (s: Show): number[] => Array.from({ length: s.slots.length + 1 }, (_, i) => i).filter((i) => talkLines(s, i));

/** Which talks have their voice saved: talk index → saved. */
export function voicedTalks(s: Show, showId: string): Map<number, boolean> {
  return new Map(talkIndexes(s).map((i) => [i, playable(showVoiceFile(showId, i))]));
}

/**
 * Voices only the talks that have none yet, one after another (each uses some of the daily voice quota).
 * Stops at the first that fails (no internet, the quota) and throws; the ones made by then are kept.
 */
export async function voiceMissing(s: Show, showId: string, onStep: (done: number, total: number) => void): Promise<number> {
  const missing = [...voicedTalks(s, showId)].filter(([, has]) => !has).map(([i]) => i);
  const cast = castOf(s.station, s.lang, s.guest, s.regular);
  for (let k = 0; k < missing.length; k++) {
    onStep(k, missing.length);
    const i = missing[k];
    keepSample(await synthesize(talkLines(s, i)!, cast), showVoiceFile(showId, i));
  }
  onStep(missing.length, missing.length);
  return missing.length;
}
