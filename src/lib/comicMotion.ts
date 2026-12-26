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
export function panelRegions(n: number, layout?: 'rows'): Region[] {
  const top = 0.06; // the title banner, if there is one
  if (layout === 'rows') return Array.from({ length: n }, (_, i) => ({ x: 0, y: top + ((1 - top) / n) * i, w: 1, h: (1 - top) / n }));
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

// ---- timing, the same for the player on screen and the video file ----
export const MOVE_MS = 900; // the camera's glide to the next panel
export const QUIET_MS = 2600; // a panel where nobody speaks
export const AFTER_MS = 700; // a breath after the last word, before moving on
export const DRIFT = 1.07; // how far the camera drifts in while a panel is said
export const BED_VOLUME = 0.1;

/**
 * The part of the page a video frame shows for a panel: the panel with a little page around it, widened to the
 * video's shape (`aspect` = width / height). In fractions of the page's width and height; it may reach past the
 * page (that's black in the video), as the whole page does in a tall video.
 */
export function videoRect(r: Region, pw: number, ph: number, aspect: number, pad = 1 / 0.94): Region {
  let w = r.w * pw * pad;
  let h = r.h * ph * pad;
  if (w / h > aspect) h = w / aspect;
  else w = h * aspect;
  const cx = (r.x + r.w / 2) * pw;
  const cy = (r.y + r.h / 2) * ph;
  return { x: (cx - w / 2) / pw, y: (cy - h / 2) / ph, w: w / pw, h: h / ph };
}

/** The camera zoomed in by `k` around the same centre. */
const zoomed = (r: Region, k: number): Region => ({ x: r.x + (r.w - r.w / k) / 2, y: r.y + (r.h - r.h / k) / 2, w: r.w / k, h: r.h / k });

export type Shot = { from: Region; to: Region; ms: number; ease: 'inout' | 'linear' };

/**
 * The whole video: the page, then each panel (glide there, drift in while it's said), then back to the page.
 * `clipMs[i]`: how long panel i's voice is (null: nobody speaks). The voices start when their panel's drift does.
 */
export function videoTimeline(regions: Region[], clipMs: (number | null)[], pw: number, ph: number, aspect: number): { shots: Shot[]; clips: { panel: number; atMs: number }[]; ms: number } {
  const page = videoRect({ x: 0, y: 0, w: 1, h: 1 }, pw, ph, aspect, 1.02);
  const shots: Shot[] = [{ from: page, to: page, ms: 800, ease: 'linear' }];
  const clips: { panel: number; atMs: number }[] = [];
  let at = 800;
  let cam = page;
  regions.forEach((r, i) => {
    const to = videoRect(r, pw, ph, aspect);
    shots.push({ from: cam, to, ms: MOVE_MS, ease: 'inout' });
    at += MOVE_MS;
    const hold = (clipMs[i] ?? 0) > 0 ? clipMs[i]! + AFTER_MS : QUIET_MS;
    if ((clipMs[i] ?? 0) > 0) clips.push({ panel: i, atMs: at });
    const drifted = zoomed(to, 1 + (DRIFT - 1) * Math.min(1, hold / 8000));
    shots.push({ from: to, to: drifted, ms: hold, ease: 'linear' });
    at += hold;
    cam = drifted;
  });
  shots.push({ from: cam, to: page, ms: MOVE_MS + 300, ease: 'inout' }, { from: page, to: page, ms: 1500, ease: 'linear' });
  at += MOVE_MS + 300 + 1500;
  return { shots, clips, ms: at };
}
