/*
 * The words of a comic: what the AI is asked for, and reading its answer safely. Pure (no React Native), so it's
 * tested. The drawing itself is lib/comics.
 */

export type ComicPanel = { scene: string; caption?: string; bubbles: { who: string; text: string }[]; sfx?: string };
export type ComicScript = {
  funny: boolean;
  noteId?: number;
  title: string;
  panels: ComicPanel[];
  /** How each character looks, so every panel (and the next comic) draws them the same. */
  cast: { name: string; look: string }[];
  /** How the artist was asked to lay the panels out ('rows': stacked full-width; older comics: a grid). */
  layout?: 'rows';
  /** Where the panels really are on the page, found in the picture ([x, y, w, h] in fractions), once known. */
  regions?: number[][];
};

/** What the script writer is told. `force`: the user asked for one now, so the funniest moment there is. */
export function comicPrompt(force: boolean, look: string): string {
  return [
    "You turn funny moments from the user's journal into a short comic strip (3 or 4 panels), drawn later as one " +
      'comic book page. Think of it like a friend who connects a moment with a famous scene: it has to be EARNED.',
    force
      ? 'They asked for a comic now: pick the funniest, most visual moment in these entries, even if it is only a little funny.'
      : 'Most of the time the answer is NO: only say yes when a moment is genuinely funny AND visual (a situation you can ' +
        'draw: something that went wrong, an absurd contrast, the cat doing cat things, a tiny everyday drama). A plain ' +
        'or sad day is never a comic. If nothing qualifies, return {"funny": false}.',
    'Every character is ORIGINAL: never a character from an existing anime, comic, film, cartoon or game, not even as a ' +
      'cameo, vision or costume. If the entry compares them to a famous character, draw an original stand-in instead ' +
      '(e.g. "a spiky-haired glowing warrior spirit", "a stern old sensei") with none of that character\'s signature look or name. ' +
      'Never make fun of their health, body, money troubles, grief, or anyone they lost; skip moments about those. ' +
      'Real people they mention may appear only as simple background characters, never mocked.',
    'Write it like a good comic: panel 1 sets the scene, the middle builds, the last panel is the punchline. Exaggerate ' +
      'for comedy but keep it true to what happened. Speech bubbles are SHORT (at most 10 words each, at most 2 per ' +
      'panel); no lyrics, no long quotes. Same language as the entry.',
    'The main character is the user (by their name). ' +
      (look ? `They look like this: ${look}. ` : 'Give them a simple, consistent cartoon look (no real photo exists). ') +
      'If their cat Şemistan is in the moment, he is a scene-stealer.',
    'Return JSON only: {"funny": true, "noteId": the id of the entry it is about, "title": a punchy comic title (max 6 words), ' +
      '"cast": [{"name", "look": one line describing how they look, for the artist}], "panels": [{"scene": what we see, ' +
      'described for an artist (place, poses, expressions), "caption": optional narrator box text, "bubbles": [{"who", "text"}], ' +
      '"sfx": optional sound effect like "SPLASH!"}]}',
  ].join('\n');
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');

/** The AI's reply as a script, tidied (or null if it isn't one). */
export function parseComicScript(reply: string): ComicScript | null {
  let raw: unknown;
  try {
    const text = reply.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    raw = JSON.parse(start >= 0 && end > start ? text.slice(start, end + 1) : text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (o.funny === false) return { funny: false, title: '', panels: [], cast: [] };
  const panels = (Array.isArray(o.panels) ? o.panels : [])
    .map((p: Record<string, unknown>): ComicPanel => ({
      scene: str(p?.scene, 400),
      caption: str(p?.caption, 120) || undefined,
      sfx: str(p?.sfx, 30) || undefined,
      bubbles: (Array.isArray(p?.bubbles) ? p.bubbles : [])
        .map((b: Record<string, unknown>) => ({ who: str(b?.who, 40), text: str(b?.text, 90) }))
        .filter((b: { who: string; text: string }) => b.who && b.text)
        .slice(0, 2),
    }))
    .filter((p) => p.scene)
    .slice(0, 4);
  const cast = (Array.isArray(o.cast) ? o.cast : [])
    .map((c: Record<string, unknown>) => ({ name: str(c?.name, 40), look: str(c?.look, 200) }))
    .filter((c: { name: string; look: string }) => c.name && c.look)
    .slice(0, 4);
  const noteId = typeof o.noteId === 'number' ? o.noteId : Number(String(o.noteId ?? '').replace(/^#/, '')) || undefined;
  const regions = Array.isArray(o.regions) && o.regions.every((r) => Array.isArray(r) && r.length === 4 && r.every((v) => typeof v === 'number')) ? (o.regions as number[][]) : undefined;
  return {
    funny: o.funny !== false && panels.length > 0,
    noteId,
    title: str(o.title, 60) || 'A day in the life',
    panels,
    cast,
    ...(o.layout === 'rows' ? { layout: 'rows' as const } : {}),
    ...(regions ? { regions } : {}),
  };
}

/** What the image model gets: one page, the panels in order, every word spelled out. */
export function drawingPrompt(s: ComicScript, withRef: boolean, selfies = 0, me = 'the main character'): string {
  const n = s.panels.length;
  // stacked rows: what the artist drew anyway, it reads well on a phone, and the motion comic frames each row
  return [
    `A single full-colour comic book page: ${n} panels stacked top to bottom, each the full width of the page and about ` +
      'the same height, with clear white gutters between them.',
    'Style: a mix of American comic books and manga. Bold black ink outlines, dynamic angles, expressive exaggerated faces, ' +
      'speed lines and halftone shading, vibrant flat colours, sound effects in big comic lettering. Clean white speech bubbles ' +
      'and yellow caption boxes with clear, readable hand-lettered text.',
    `Title banner at the top: "${s.title}".`,
    ...s.panels.map((p, i) =>
      [
        `Panel ${i + 1}: ${p.scene}`,
        p.caption ? `Caption box: "${p.caption}"` : '',
        ...p.bubbles.map((b) => `Speech bubble from ${b.who}: "${b.text}"`),
        p.sfx ? `Sound effect: "${p.sfx}"` : '',
      ]
        .filter(Boolean)
        .join(' '),
    ),
    s.cast.length ? `Characters (draw them the same in every panel): ${s.cast.map((c) => `${c.name}: ${c.look}`).join('; ')}.` : '',
    selfies
      ? `The ${selfies > 1 ? 'first attached photos are' : 'first attached photo is'} of ${me}: draw ${me} as a comic ` +
        'character who is clearly recognisable as this person (face shape, hair, beard, glasses, skin tone), stylised, not a photo.'
      : '',
    withRef
      ? 'The attached comic page is an earlier comic with the same characters: keep their faces, hair, clothes and the cat exactly ' +
        'as they look there, but draw a completely new scene. Do not copy its panels or text.'
      : '',
    'All characters are original designs: do not draw any character from an existing anime, manga, comic, film, cartoon or ' +
      'game, and no logos or brand marks.',
    'Write every bubble, caption and title exactly as given, spelled correctly, and no other text. No signature, no watermark.',
  ]
    .filter(Boolean)
    .join('\n');
}
