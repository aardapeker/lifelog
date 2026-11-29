import { zlibSync } from 'fflate';

/*
 * Pixel art without a drawing library: a grid of palette letters becomes a small PNG (fflate packs it), shown
 * by a plain Image at the screen's own pixel size, so every pixel stays a crisp square. Used by the dithered
 * cover on the mini player's display and the stations' pixel mascots. Pure (no React Native), so it's tested.
 */

export type Rgba = [number, number, number, number];
/** A picture: rows of letters, each letter a colour from the palette ('.' and unknown letters are see-through). */
export type Grid = string[];

/** '#FF2FD0' (+ an opacity) → [r, g, b, a]. */
export function rgba(hex: string, alpha = 1): Rgba {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), Math.round(alpha * 255)];
}

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** An RGBA picture (w × h) as PNG bytes. */
export function png(w: number, h: number, pixels: Uint8Array): Uint8Array {
  const raw = new Uint8Array(h * (w * 4 + 1)); // each row starts with filter 0 (none)
  for (let y = 0; y < h; y++) raw.set(pixels.subarray(y * w * 4, (y + 1) * w * 4), y * (w * 4 + 1) + 1);
  const head = new Uint8Array(13);
  const v = new DataView(head.buffer);
  v.setUint32(0, w);
  v.setUint32(4, h);
  head.set([8, 6, 0, 0, 0], 8); // 8 bits, RGBA
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlibSync(raw)), chunk('IEND', new Uint8Array())];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function base64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x2000) s += String.fromCharCode(...bytes.subarray(i, i + 0x2000));
  return btoa(s);
}

/** A grid of letters, each pixel drawn as a `scale` × `scale` square, as a data: URI for an Image. */
export function gridUri(grid: Grid, palette: Record<string, Rgba>, scale: number): string {
  const gh = grid.length;
  const gw = Math.max(...grid.map((r) => r.length));
  const w = gw * scale;
  const out = new Uint8Array(w * gh * scale * 4);
  for (let y = 0; y < gh; y++)
    for (let x = 0; x < gw; x++) {
      const c = palette[grid[y][x]];
      if (!c) continue;
      for (let dy = 0; dy < scale; dy++)
        for (let dx = 0; dx < scale; dx++) out.set(c, ((y * scale + dy) * w + x * scale + dx) * 4);
    }
  return `data:image/png;base64,${base64(png(w, gh * scale, out))}`;
}

// ---- dither: a cover as the display's dots (ordered, Bayer 4 × 4, like old LCDs and the Game Boy) ----

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);

/**
 * A picture's brightness (RGBA, w × h) shrunk to `size` × `size` and dithered into the display's three levels:
 * '.' a dot that's off (faint), 'd' half lit, 'a' lit. The contrast is stretched first, so a dark cover still
 * shows its shapes.
 */
export function ditherGrid(rgbaPixels: Uint8Array, w: number, h: number, size: number): Grid {
  // the middle square of the picture, averaged into size × size cells
  const side = Math.min(w, h);
  const ox = Math.floor((w - side) / 2);
  const oy = Math.floor((h - side) / 2);
  const lum = new Float32Array(size * size);
  for (let cy = 0; cy < size; cy++)
    for (let cx = 0; cx < size; cx++) {
      const x0 = ox + Math.floor((cx * side) / size);
      const x1 = Math.max(x0 + 1, ox + Math.floor(((cx + 1) * side) / size));
      const y0 = oy + Math.floor((cy * side) / size);
      const y1 = Math.max(y0 + 1, oy + Math.floor(((cy + 1) * side) / size));
      let sum = 0;
      let n = 0;
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          const i = (y * w + x) * 4;
          sum += 0.2126 * rgbaPixels[i] + 0.7152 * rgbaPixels[i + 1] + 0.0722 * rgbaPixels[i + 2];
          n++;
        }
      lum[cy * size + cx] = sum / n / 255;
    }
  // stretch: the darkest 6% → 0, the brightest 6% → 1 (hard contrast, so shapes read at 42 points, not static)
  const sorted = [...lum].sort((a, b) => a - b);
  const lo = sorted[Math.floor(sorted.length * 0.06)];
  const hi = sorted[Math.ceil(sorted.length * 0.94) - 1];
  const span = Math.max(0.08, hi - lo);
  const curve = (v: number) => v * v * (3 - 2 * v); // an S-curve: darks darker, lights lighter, fewer half dots
  const grid: Grid = [];
  for (let y = 0; y < size; y++) {
    let row = '';
    for (let x = 0; x < size; x++) {
      const v = curve(Math.min(1, Math.max(0, (lum[y * size + x] - lo) / span))) * 2; // 0…2: off → half → lit
      const level = Math.min(2, Math.floor(v) + (v % 1 > BAYER[(y % 4) * 4 + (x % 4)] ? 1 : 0));
      row += '.da'[level];
    }
    grid.push(row);
  }
  return grid;
}

/** The display's three dot colours in the station's colour: off (faint, like an unlit LCD dot), half, lit. */
export const lcdPalette = (accent: string): Record<string, Rgba> => ({ '.': rgba(accent, 0.07), d: rgba(accent, 0.42), a: rgba(accent, 1) });

/**
 * A smaller copy of a cover, enough for the dots and much quicker to fetch and unpack: Spotify's 64 px version
 * (its URLs name the size), Deezer's 56 px one. Anything else stays as it is.
 */
export function smallCover(url: string): string {
  if (/i\.scdn\.co\/image\/ab67616d0000(b273|1e02)/.test(url)) return url.replace(/ab67616d0000(b273|1e02)/, 'ab67616d00004851');
  if (/dzcdn\.net\/images\/.+\/\d+x\d+-/.test(url)) return url.replace(/\/\d+x\d+-/, '/56x56-');
  return url;
}
