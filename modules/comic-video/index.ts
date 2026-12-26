import { requireOptionalNativeModule } from 'expo';

/** A camera move over the page: from one part of it to another (fractions of its width and height). */
export type NativeShot = { from: number[]; to: number[]; ms: number; ease: 'inout' | 'linear' };

export type ComicVideoSpec = {
  image: string; // the page (a file path)
  out: string; // where the .mp4 goes
  width: number;
  height: number;
  fps: number;
  shots: NativeShot[];
  clips: { path: string; atMs: number }[]; // voices (.wav), placed in time
  bed?: string | null; // music under it all (any audio file), looped
  bedVolume: number;
};

interface ComicVideoNative {
  /** Where the panels are on a page (found by the gaps between them), [x, y, w, h] in fractions, in reading order. */
  panels(image: string): Promise<number[][]>;
  /** Makes the video; resolves with its path. Runs off the main thread (it takes a few seconds). */
  render(spec: ComicVideoSpec): Promise<string>;
}

/** null in builds made before the module existed (1.0.135). */
export const ComicVideo = requireOptionalNativeModule<ComicVideoNative>('ComicVideo');
