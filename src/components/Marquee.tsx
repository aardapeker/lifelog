import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native';

const GAP = 48; // between the end of the text and its next round
const SPEED = 32; // px a second: readable, like a car stereo's display
const HOLD_MS = 1600; // it rests at the start before each round

/**
 * A line that scrolls sideways when it doesn't fit (like Spotify's player, or a car stereo's display): it rests at
 * the start, slides through, and comes round again seamlessly (two copies, one after the other). Text that fits
 * just sits still. `key` the text to start over when it changes.
 */
export function Marquee({ text, style }: { text: string; style?: StyleProp<TextStyle> }) {
  const [box, setBox] = useState(0);
  const [width, setWidth] = useState(0);
  const x = useRef(new Animated.Value(0)).current;
  const scrolls = width > box + 1 && box > 0;

  useEffect(() => {
    x.setValue(0);
    if (!scrolls) return;
    const run = width + GAP;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.delay(HOLD_MS),
        Animated.timing(x, { toValue: -run, duration: (run / SPEED) * 1000, easing: Easing.linear, useNativeDriver: true }),
        Animated.timing(x, { toValue: 0, duration: 0, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [scrolls, width, x, text]);

  return (
    <View style={styles.box} onLayout={(e) => setBox(e.nativeEvent.layout.width)}>
      <Animated.View style={[styles.row, { transform: [{ translateX: x }] }]}>
        <Text style={style} numberOfLines={1} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
          {text}
        </Text>
        {scrolls && (
          <Text style={[style, { marginLeft: GAP }]} numberOfLines={1}>
            {text}
          </Text>
        )}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { overflow: 'hidden', alignSelf: 'stretch' },
  // wide enough for the text's own width (it measures itself), never squeezed by the box
  row: { flexDirection: 'row', width: 10_000 },
});
