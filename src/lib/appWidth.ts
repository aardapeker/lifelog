import { useWindowDimensions } from 'react-native';

/**
 * The app's widest: on a tablet the whole app is a centred column this wide (a big phone in the middle), since
 * every page is laid out for a phone. Stretched across a landscape tablet, lines ran 2,000 px wide, the station's
 * sun filled the screen and the tab bar's icons sat miles apart.
 */
export const MAX_APP_WIDTH = 760;

/** The width the app's pages get: the window's, up to MAX_APP_WIDTH. Use it instead of the window's width. */
export function useAppWidth(): number {
  return Math.min(useWindowDimensions().width, MAX_APP_WIDTH);
}
