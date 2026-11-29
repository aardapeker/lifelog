import { router, type Href } from 'expo-router';
import { useSyncExternalStore } from 'react';
import { Dimensions, useWindowDimensions } from 'react-native';

/*
 * Lifelog on a tablet, Spotify-style. On a wide screen (a landscape tablet) the On Air player sits as a panel on
 * the right while a show is on, and the app keeps the rest; otherwise the app fills the screen, like Spotify (a
 * 1,000-wide limit left dark strips on both sides, Arda said). A phone, or a tablet held upright, is the usual
 * single screen.
 */

/** From this window width on, the player can be a side panel. */
export const WIDE = 900;
/** The player panel's width. */
export const PANEL_WIDTH = 420;

const isWide = (width: number) => width >= WIDE;
export const useWide = () => isWide(useWindowDimensions().width);

// ---- is the side panel open (on a wide screen, while a show is on) ----
let panelOpen = true;
const listeners = new Set<() => void>();
export function setPanelOpen(open: boolean) {
  if (open === panelOpen) return;
  panelOpen = open;
  listeners.forEach((l) => l());
}
export const usePanelOpen = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => panelOpen,
  );

/** The width the app's pages get: the window's, less the panel when it's showing. */
export function mainWidth(window: number, panel: boolean): number {
  return panel && isWide(window) ? window - PANEL_WIDTH : window;
}

/** The width the pages get (set by the root layout). Use it instead of the window's width. */
let current = Dimensions.get('window').width;
const widthListeners = new Set<() => void>();
export function setAppWidth(w: number) {
  if (w === current) return;
  current = w;
  widthListeners.forEach((l) => l());
}
export const useAppWidth = () =>
  useSyncExternalStore(
    (l) => {
      widthListeners.add(l);
      return () => widthListeners.delete(l);
    },
    () => current,
  );

/**
 * Opens the player: the full-screen page on a phone; on a wide screen the side panel (no page: it's right there).
 * `how`: the route change a phone makes (`replace` from the station page, so Back skips it).
 */
export function openPlayer(how: 'push' | 'replace' | 'navigate' = 'push') {
  if (isWide(Dimensions.get('window').width)) {
    setPanelOpen(true);
    if (how === 'replace' && router.canGoBack()) router.back(); // the station page goes, the show is in the panel
    return;
  }
  const to: Href = '/onair';
  if (how === 'replace') router.replace(to);
  else if (how === 'navigate') router.navigate(to);
  else router.push(to);
}
