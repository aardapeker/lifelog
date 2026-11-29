import { decode } from 'jpeg-js';
import { useEffect, useMemo, useState } from 'react';
import { Image, PixelRatio, StyleSheet, View, type StyleProp, type ImageStyle } from 'react-native';
import { FRAMES, mascotFrames, SIZE } from '../lib/mascots';
import { ditherGrid, gridUri, lcdPalette, rgba, smallCover } from '../lib/pixels';
import type { Skin } from '../lib/skins';

/*
 * The radio's pixel bits, drawn without a graphics library: the station's mascot, the display's EQ bars and
 * the cover dithered into the display's dots. Pictures are made once as small PNGs at the screen's own pixel
 * size (lib/pixels), so they stay crisp; they all stand still while the show is paused.
 */

/** How many real pixels one art pixel gets, so `size` points hold `cells` art pixels crisply. */
const scaleFor = (size: number, cells: number) => Math.max(1, Math.ceil(PixelRatio.getPixelSizeForLayoutSize(size) / cells));

/** Plays `count` frames while `on`, one every `ms`; frame 0 while off. */
function useFrame(count: number, ms: number, on: boolean): number {
  const [f, setF] = useState(0);
  useEffect(() => {
    if (!on) {
      setF(0);
      return;
    }
    const t = setInterval(() => setF((x) => (x + 1) % count), ms);
    return () => clearInterval(t);
  }, [count, ms, on]);
  return f;
}

/**
 * The station's pixel mascot (lib/mascots): it plays along with the song, reacts while the hosts talk (Riff's
 * headbanger goes wild, Şemistan opens an eye), and rests while the show is paused.
 */
export function PixelMascot({ stationKey, skin, playing, talking, size = 32 }: { stationKey: string; skin: Skin; playing: boolean; talking: boolean; size?: number }) {
  const frames = useMemo(() => {
    const palette = { a: rgba(skin.accent), s: rgba(skin.second), w: rgba('#F4F1FF'), d: rgba(skin.accent, 0.45) };
    const scale = scaleFor(size, SIZE);
    return mascotFrames(stationKey, talking).map((g) => gridUri(g, palette, scale));
  }, [stationKey, skin, talking, size]);
  const f = useFrame(FRAMES, talking ? 200 : 320, playing);
  // every frame stays loaded, only the current one shows: swapping one Image's source would flicker
  return (
    <View style={{ width: size, height: size }} accessible={false}>
      {frames.map((uri, i) => (
        <Image key={i} source={{ uri }} style={[StyleSheet.absoluteFill, { width: size, height: size, opacity: i === f ? 1 : 0 }]} fadeDuration={0} />
      ))}
    </View>
  );
}

const BARS = 7;
const SEGMENTS = 4;

/**
 * A car stereo's spectrum: a few bars of lit segments in the display's colour. They dance while a song plays
 * (the low ones jump highest), flicker lower and choppier while the hosts talk, and lie flat when paused. Made up
 * (the song plays in Spotify, out of reach), but it moves with what's on.
 */
export function EqBars({ color, playing, talking }: { color: string; playing: boolean; talking: boolean }) {
  const [levels, setLevels] = useState<number[]>(() => Array(BARS).fill(1));
  useEffect(() => {
    if (!playing) {
      setLevels(Array(BARS).fill(1));
      return;
    }
    const t = setInterval(
      () =>
        setLevels((prev) =>
          prev.map((was, i) => {
            const top = talking ? 3 : SEGMENTS - (i > 4 ? 1 : 0); // voices stay low, the bass reaches the top
            const want = 1 + Math.floor(Math.random() * top);
            return Math.max(1, Math.min(top, want > was ? want : was - 1)); // jump up, fall a step at a time
          }),
        ),
      talking ? 90 : 140,
    );
    return () => clearInterval(t);
  }, [playing, talking]);
  return (
    <View style={styles.eq} accessible={false}>
      {levels.map((lv, i) => (
        <View key={i} style={styles.eqBar}>
          {Array.from({ length: SEGMENTS }, (_, s) => (
            <View key={s} style={[styles.seg, { backgroundColor: color, opacity: SEGMENTS - s <= lv ? 1 : 0.13 }]} />
          ))}
        </View>
      ))}
    </View>
  );
}

const DOTS = 22; // the dithered cover's dots across (28 was too fine at 42 points: it read as static)
const covers = new Map<string, string>(); // url + colour → its dithered picture (a few, the show's covers)

async function dithered(url: string, accent: string, scale: number): Promise<string> {
  const key = `${url}|${accent}|${scale}`;
  const hit = covers.get(key);
  if (hit) return hit;
  const res = await fetch(smallCover(url));
  const img = decode(new Uint8Array(await res.arrayBuffer()), { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 64 });
  const uri = gridUri(ditherGrid(img.data, img.width, img.height, DOTS), lcdPalette(accent), scale);
  if (covers.size > 40) covers.delete(covers.keys().next().value!);
  covers.set(key, uri);
  return uri;
}

/**
 * The song's cover as the display's dots: shrunk to 22 × 22 and dithered in the station's colour, like a cover on
 * an old LCD. The real cover shows until the dots are ready (and stays if the picture can't be read).
 */
export function DitheredCover({ url, accent, size, style }: { url: string; accent: string; size: number; style?: StyleProp<ImageStyle> }) {
  const [uri, setUri] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setUri(null);
    dithered(url, accent, scaleFor(size, DOTS))
      .then((u) => live && setUri(u))
      .catch(() => {}); // not a JPEG, or offline: the real cover stays
    return () => {
      live = false;
    };
  }, [url, accent, size]);
  return <Image source={{ uri: uri ?? url }} style={[{ width: size, height: size }, style]} fadeDuration={0} />;
}

const styles = StyleSheet.create({
  eq: { flexDirection: 'row', alignItems: 'flex-end', gap: 1.5, height: 11 },
  eqBar: { gap: 1 },
  seg: { width: 3, height: 2 },
});
