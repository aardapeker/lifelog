import type { Grid } from './pixels';

/*
 * Each station's pixel mascot (16 × 16, four frames): Neon's outrun sunset, Night Shift's moon over a blinking
 * cursor, Gebze Rock's headbanger, Tuzla Arabesk's tea glass steaming, Your Friend's beating heart, and Şemistan
 * asleep on Chill. Letters: 'a' the station's colour, 's' its second colour, 'w' light, 'd' the colour dimmed.
 * `talking` is the hosts on the mic: some mascots react (the headbanger goes wild, Şemistan opens an eye).
 */

export const SIZE = 16;
export const FRAMES = 4;

type Canvas = { put: (x: number, y: number, c: string) => void; grid: () => Grid };

function canvas(): Canvas {
  const px = Array.from({ length: SIZE }, () => Array<string>(SIZE).fill('.'));
  return {
    put: (x, y, c) => {
      const xi = Math.round(x);
      const yi = Math.round(y);
      if (xi >= 0 && xi < SIZE && yi >= 0 && yi < SIZE) px[yi][xi] = c;
    },
    grid: () => px.map((r) => r.join('')),
  };
}

/** Draws a little picture (rows of letters, '.' left alone) with its top-left corner at x, y. */
function stamp(c: Canvas, art: string[], x: number, y: number) {
  art.forEach((row, dy) => [...row].forEach((ch, dx) => ch !== '.' && c.put(x + dx, y + dy, ch)));
}

// ---- Neon FM: a striped sun sinking behind a grid road that rolls towards you ----
function sunset(f: number): Grid {
  const c = canvas();
  for (let y = 2; y <= 9; y++)
    for (let x = 0; x < SIZE; x++) {
      if ((x - 7.5) ** 2 + (y - 9.5) ** 2 > 7 ** 2) continue;
      if (y >= 5 && (y - f) % 3 === 0) continue; // the sun's cuts, creeping down
      c.put(x, y, y <= 4 ? 'w' : 'a');
    }
  for (let x = 0; x < SIZE; x++) c.put(x, 10, 's'); // the horizon
  for (let k = -3; k <= 3; k++) for (let y = 11; y < SIZE; y++) c.put(7.5 + k * (y - 10) * 1.1, y, 'd'); // the road's lines
  for (let i = 0; i < 4; i++) {
    const t = i + 1 - f / FRAMES; // rolling towards you, further apart as they come closer
    const y = Math.round(10 + t * t * 0.42);
    if (y > 11) for (let x = 0; x < SIZE; x++) c.put(x, y, 's'); // (one right under the horizon would merge with it)
  }
  return c.grid();
}

// ---- Night Shift FM: a crescent moon, stars that twinkle, a prompt with its cursor blinking ----
const STARS: [number, number][] = [[11, 2], [14, 5], [9, 6], [13, 9], [2, 10], [7, 1]];
const PROMPT = ['a...', '.a..', '..a.', '.a..', 'a...'];
function terminal(f: number, talking: boolean): Grid {
  const c = canvas();
  for (let y = 0; y < 9; y++)
    for (let x = 0; x < 9; x++)
      if ((x - 4) ** 2 + (y - 4) ** 2 <= 14 && (x - 6) ** 2 + (y - 3) ** 2 > 9) c.put(x, y, 'w');
  STARS.forEach(([x, y], i) => {
    const phase = (f + i) % FRAMES;
    if (phase === 0) {
      c.put(x, y, 'a');
      c.put(x - 1, y, 'd');
      c.put(x + 1, y, 'd');
      c.put(x, y - 1, 'd');
      c.put(x, y + 1, 'd');
    } else if (phase !== 2) c.put(x, y, 'd');
  });
  stamp(c, PROMPT, 1, 11);
  // the cursor: blinks, and types along while the hosts talk
  const typed = talking ? f % FRAMES : 0;
  for (let i = 0; i < typed; i++) c.put(5 + i * 2, 15, 'd');
  if (talking || f < 2) for (let y = 11; y <= 15; y++) for (let x = 0; x < 2; x++) c.put(5 + typed * 2 + x, y, 'a');
  return c.grid();
}

// ---- Gebze Rock: a stickman headbanging with his guitar, flames at his feet ----
const ROCKER_UP = [
  '....www.....',
  '...wwwww....',
  '..awwwww....',
  '.aa.www.....',
  'a....w......',
  '...wwwww....',
  '..w..w..w...',
  '.w...w.sss..',
  '.....wssssw.',
  '....w.wsss..',
  '...w...w....',
  '..ww...ww...',
];
const ROCKER_DOWN = [
  '............',
  '......aa....',
  '....www.a...',
  '...wwwww.a..',
  '...wwwwwa...',
  '....wwwa....',
  '..w.ww..w...',
  '.w...w.sss..',
  '.....wssssw.',
  '....w.wsss..',
  '...w...w....',
  '..ww...ww...',
];
function rocker(f: number, talking: boolean): Grid {
  const c = canvas();
  const down = talking ? f % 2 === 1 : f === 2; // a slow nod to the song, wild while Riff's on the mic
  stamp(c, down ? ROCKER_DOWN : ROCKER_UP, 2, 1);
  // flames: two rows that flicker
  for (let x = 0; x < SIZE; x++) {
    const h = (x * 7 + f * 3) % 5;
    c.put(x, 15, h < 4 ? 's' : 'a');
    if (h < 2) c.put(x, 14, 'a');
    if (h === 0 && talking) c.put(x, 13, 's');
  }
  return c.grid();
}

// ---- Tuzla Arabesk: a tulip tea glass on its saucer, steam rising ----
const WAIST = [3.5, 3, 2.5, 2, 2.5, 3, 3, 2.5]; // the glass's half width, top to bottom (the tulip shape)
function tea(f: number): Grid {
  const c = canvas();
  WAIST.forEach((half, i) => {
    const y = 6 + i;
    const l = Math.round(7.5 - half);
    const r = Math.round(7.5 + half);
    c.put(l, y, 'w');
    c.put(r, y, 'w');
    for (let x = l + 1; x < r; x++) if (i > 0) c.put(x, y, i === 1 ? 'a' : 's'); // the tea, with its light top
  });
  for (let x = 3; x <= 12; x++) c.put(x, 14, 'a'); // the saucer
  for (let x = 5; x <= 10; x++) c.put(x, 15, 'd');
  // two wisps of steam, drifting up (a broken line, so it reads as steam)
  for (let y = 0; y <= 4; y++) {
    if ((y + f) % 3 === 2) continue;
    c.put(6 + Math.round(Math.sin((y + f) * 1.3)), y, 'd');
    if ((y + f) % 3 !== 0) c.put(9 + Math.round(Math.sin((y + f) * 1.3 + 2)), y + 1, 'd');
  }
  return c.grid();
}

// ---- Your Friend: a heart beating (lub-dub, rest), with a little shine ----
const BEAT = [0.78, 1, 0.84, 0.94];
function heart(f: number, talking: boolean): Grid {
  const c = canvas();
  const s = (talking ? BEAT[f] : BEAT[[0, 0, 1, 2][f]]) * 6.6;
  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++) {
      const u = (x - 7.5) / s;
      const v = -(y - 7.2) / s;
      if ((u * u + v * v - 1) ** 3 - u * u * v ** 3 <= 0) c.put(x, y, 'a');
    }
  c.put(5, 5, 'w');
  c.put(4, 6, 'w');
  return c.grid();
}

// ---- Chill: Şemistan curled up asleep, his tail swishing, the Z's floating up ----
const CAT = [
  '.a...a..........',
  '.aa.aa..........',
  '.aaaaa..aaaaa...',
  'aaaaaaa.aaaaaa..',
  'a..a..aaaaaaaa..', // eyes shut
  'aaaaaaaaaaaaaaa.',
  '.aaaaaaaaaaaaaa.',
  '..aaaaaaaaaaaa..',
];
const Z = ['wwww', '..w.', '.w..', 'wwww'];
function cat(f: number, talking: boolean): Grid {
  const c = canvas();
  stamp(c, CAT, 0, 8);
  if (talking && f % 2 === 0) c.put(1, 12, 'w'); // an eye opens: did someone say his name?
  // the tail, its tip flicking
  c.put(15, 14, 'a');
  c.put(15, 13, 'a');
  c.put(f % 2 ? 14 : 15, 12, 'a');
  if (!talking) {
    stamp(c, Z, 7, 3 - (f % 2)); // Z z z, floating up
    c.put(12, 1 - (f % 2) + 1, 'w');
    if (f > 1) c.put(14, 0, 'w');
  }
  return c.grid();
}

const DRAW: Record<string, (f: number, talking: boolean) => Grid> = {
  neon: sunset,
  nightshift: terminal,
  rock: rocker,
  arabesk: tea,
  friend: heart,
  chill: cat,
};

/** The station's mascot's frames (4), for a song playing or for the hosts talking. */
export function mascotFrames(stationKey: string, talking: boolean): Grid[] {
  const draw = DRAW[stationKey] ?? heart;
  return Array.from({ length: FRAMES }, (_, f) => draw(f, talking));
}
