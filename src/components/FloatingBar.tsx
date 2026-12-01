import { useState, type ReactNode } from 'react';
import { StyleSheet, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FrostedGlass, type useBlurSource } from './Glass';

/*
 * The top bar most pages have: it floats over the page (no strip of its own, no card under it), and once the
 * page scrolls under it, it turns into frosted glass. Put the page in a <BlurSource> and this bar after it.
 */

/** Has the page scrolled under the bar? Give `onScroll` to the ScrollView. */
export function useScrolled() {
  const [scrolled, setScrolled] = useState(false);
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const now = e.nativeEvent.contentOffset.y > 12;
    if (now !== scrolled) setScrolled(now);
  };
  return { scrolled, onScroll };
}

/** How far down the page's content starts, so it begins under the bar. */
export const BAR_SPACE = 66;

export function FloatingBar({ blur, scrolled, children }: { blur: ReturnType<typeof useBlurSource>; scrolled: boolean; children: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.bar, { paddingTop: insets.top + 8 }]}>
      {scrolled && <FrostedGlass target={blur} style={StyleSheet.absoluteFill} />}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { position: 'absolute', top: 0, left: 0, right: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingBottom: 8 },
});
