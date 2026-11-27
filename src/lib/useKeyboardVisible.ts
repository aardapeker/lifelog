import { useEffect, useState } from 'react';
import { Dimensions, Keyboard } from 'react-native';

/**
 * How tall the on-screen keyboard is right now (0 when it's closed). A Modal drawn edge to edge
 * doesn't get resized for the keyboard, so a sheet in one lifts itself by this much.
 */
const MIN = 150; // dp: shorter than any on-screen keyboard, taller than a navigation bar

export function useKeyboardHeight(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    // on edge-to-edge screens the reported height can leave out the navigation bar under the keyboard
    // (the song picker's search box stayed hidden by just that much), so the keyboard's top edge is
    // measured from the bottom of the screen too, and the larger one wins
    // and some Android phones (edge to edge) report a last "keyboard" as it closes that's only the navigation
    // bar's height: the song picker then stayed lifted by that much over a black strip. No real keyboard is
    // that short, so anything under MIN counts as closed
    const show = Keyboard.addListener('keyboardDidShow', (e) => {
      const h = Math.max(e.endCoordinates.height, Dimensions.get('screen').height - e.endCoordinates.screenY);
      setHeight(h >= MIN ? h : 0);
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => setHeight(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return height;
}

/** True while the on-screen keyboard is open. */
export function useKeyboardVisible(): boolean {
  return useKeyboardHeight() > 0;
}
