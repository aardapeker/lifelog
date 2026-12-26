import type { ComicScript } from './comicScript';
import type { Sfx } from './sfx';

/*
 * A comic page as a motion comic: the camera frames one panel at a time, a narrator reads the captions, each
 * character speaks their bubbles in their own voice, and the sound effects play. Pure (no React Native), so it's
 * tested; the player is components/ComicPlayer.
 */

/** A part of the page, in fractions of its width and height. */
export type Region = { x: number; y: number; w: number; h: number };

/**
 * Where each panel sits on the page, the way the artist is asked to lay them out (comicScript's drawingPrompt):
 * 4 = a 2×2 grid, 3 = one wide panel on top and two below, 2 = one above the other. The top strip may hold the
 * title. A little generous: the camera frames the panel with some page around it, so a slightly different
 * drawing still fits.
 */
export function panelRegions(n: number): Region[] {
  const top = 0.06; // the title banner, if there is one
  const h = (1 - top) / 2;
  if (n >= 4)
    return [
      { x: 0, y: top, w: 0.5, h },
      { x: 0.5, y: top, w: 0.5, h },
      { x: 0, y: top + h, w: 0.5, h },
      { x: 0.5, y: top + h, w: 0.5, h },
    ];
  if (n === 3)
    return [
      { x: 0, y: top, w: 1, h },
      { x: 0, y: top + h, w: 0.5, h },
      { x: 0.5, y: top + h, w: 0.5, h },
    ];
  if (n === 2)
    return [
      { x: 0, y: top, w: 1, h },
      { x: 0, y: top + h, w: 1, h },
    ];
  return [{ x: 0, y: 0, w: 1, h: 1 }];
}

/**
 * The camera for a region: how much to zoom and how far to move a picture of `pw`×`ph` (shown fitted and centred
 * in a `vw`×`vh` view) so the region fills the view. Scale is around the picture's centre, then the move.
 */
export function frame(r: Region, pw: number, ph: number, vw: number, vh: number): { scale: number; x: number; y: number } {
  const scale = Math.max(1, Math.min(vw / (r.w * pw), vh / (r.h * ph)) * 0.94);
  const cx = (r.x + r.w / 2 - 0.5) * pw;
  const cy = (r.y + r.h / 2 - 0.5) * ph;
  return { scale, x: -cx * scale, y: -cy * scale };
}

/** Gemini voices for a comic: a trailer-style narrator, the user, the cat, and the rest in turn. */
const NARRATOR = { name: 'Narrator', voice: 'Charon', style: 'Read like a dramatic comic-book narrator in a movie trailer, with a wink.' };
const OTHERS = ['Kore', 'Fenrir', 'Leda', 'Algenib'];

export type ComicCast = { name: string; voice: string; style: string }[];

/** Who speaks with which voice: the user ("me") gets Puck, a cat gets a grumpy voice, everyone else in turn. */
export function comicCast(s: ComicScript, me: string): ComicCast {
  const speakers = [...new Set(s.panels.flatMap((p) => p.bubbles.map((b) => b.who)))];
  let k = 0;
  const cast: ComicCast = [NARRATOR];
  for (const who of speakers) {
    const look = s.cast.find((c) => c.name.toLowerCase() === who.toLowerCase())?.look ?? '';
    if (me && who.toLowerCase().includes(me.toLowerCase()))
      cast.push({ name: who, voice: 'Puck', style: 'Expressive, a bit sarcastic, like a comic hero who is having a rough day.' });
    else if (/\bcat\b|kedi|şemistan|semistan/i.test(`${who} ${look}`))
      cast.push({ name: who, voice: 'Algenib', style: 'A grumpy, judgmental cat who thinks he runs the house. Slow and unimpressed.' });
    else cast.push({ name: who, voice: OTHERS[k++ % OTHERS.length], style: 'Lively and expressive, like a voice actor in an animated comic.' });
  }
  return cast;
}

/** A comic sound effect ("SPLASH!", "KNOCK KNOCK", "Ding dong") as one of the radio's sounds, if one fits. */
export function sfxFor(text?: string): Sfx | null {
  if (!text) return null;
  const t = text.toLowerCase();
  if (/knock|tok\s*tok|bam\s*bam/.test(t)) return 'knock';
  if (/ding\s*dong|doorbell/.test(t)) return 'doorbell';
  if (/ring|dring|brr+ing/.test(t)) return 'ring';
  if (/bzz+|vibrat|buzz/.test(t)) return 'buzz';
  if (/ha\s*ha|hah|lol|laugh/.test(t)) return 'laugh';
  if (/clap|applause/.test(t)) return 'applause';
  if (/riff|guitar|wah|twang/.test(t)) return 'riff';
  if (/thud|stomp|bang|boom/.test(t)) return 'ceiling';
  return null;
}

/** What's said in a panel, in order: the caption (narrator), then the bubbles; the sound goes first. */
export function panelLines(p: ComicScript['panels'][number]): { speaker: string; text: string }[] {
  const lines = [...(p.caption ? [{ speaker: 'Narrator', text: p.caption }] : []), ...p.bubbles.map((b) => ({ speaker: b.who, text: b.text }))];
  const fx = sfxFor(p.sfx);
  // the sound rides on the first line (a panel with nothing said stays quiet: a voice can't be made of no words)
  if (fx && lines.length) lines[0] = { ...lines[0], text: `<sfx:${fx}> ${lines[0].text}` };
  return lines;
}
