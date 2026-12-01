import * as Haptics from 'expo-haptics';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, Pressable, StyleSheet, View, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';
import { colors } from '../lib/theme';

/*
 * Small motion kit on React Native's own Animated (native driver, no extra native libs):
 * press springs, fade-ins, typing dots, and haptics.
 */

/**
 * One buzz you can feel, kept for moments that matter (an entry saved), never for ordinary taps.
 * Settings → Writing turns it off. Never throws (some phones have no vibration motor).
 */
let buzz = true;
export const haptic = {
  setEnabled: (on: boolean) => {
    buzz = on;
  },
  success: () => {
    if (buzz) Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  },
  error: () => {
    if (buzz) Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
  },
  tick: () => {
    if (buzz) Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  },
};

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/** A Pressable that squishes a little when pressed and springs back. Takes plain (non-function) styles. */
export function PressScale({
  style,
  children,
  scaleTo = 0.94,
  onPressIn,
  onPressOut,
  ...rest
}: Omit<PressableProps, 'style' | 'children'> & { style?: StyleProp<ViewStyle>; children: ReactNode; scaleTo?: number }) {
  const scale = useRef(new Animated.Value(1)).current;
  const to = (v: number) =>
    Animated.spring(scale, { toValue: v, useNativeDriver: true, speed: 40, bounciness: v === 1 ? 12 : 0 }).start();
  return (
    <AnimatedPressable
      {...rest}
      style={[style, { transform: [{ scale }] }]}
      onPressIn={(e) => {
        to(scaleTo);
        onPressIn?.(e);
      }}
      onPressOut={(e) => {
        to(1);
        onPressOut?.(e);
      }}
    >
      {children}
    </AnimatedPressable>
  );
}

/** Fades and slides its children in on mount. `delay` staggers lists. */
export function FadeIn({
  children,
  delay = 0,
  from = 14,
  style,
}: {
  children: ReactNode;
  delay?: number;
  from?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    // a safety net: Android can drop a native animation when a lot changes at once (the hosts cutting in right
    // after a seek to the song's last seconds), and a fade that never finishes left things invisible for good:
    // the booth as a black panel, the Radio tab's On air card missing. Interrupted or late, it's shown anyway.
    const show = () => t.setValue(1);
    const late = setTimeout(show, delay + 900);
    Animated.timing(t, {
      toValue: 1,
      duration: 380,
      delay,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (!finished) show();
    });
    return () => clearTimeout(late);
  }, [t, delay]);
  return (
    <Animated.View
      style={[
        style,
        { opacity: t, transform: [{ translateY: t.interpolate({ inputRange: [0, 1], outputRange: [from, 0] }) }] },
      ]}
    >
      {children}
    </Animated.View>
  );
}

/** Stagger for the first items of a list; later ones (scrolled into view) come in right away. */
export const stagger = (index: number, step = 45) => (index < 10 ? index * step : 0);

/** A placeholder that shimmers while something loads: shapes of what's coming, not a spinner. */
export function Shimmer({ style }: { style?: StyleProp<ViewStyle> }) {
  const t = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(t, { toValue: 1, duration: 750, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
        Animated.timing(t, { toValue: 0, duration: 750, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [t]);
  return (
    <Animated.View
      style={[
        { backgroundColor: colors.raised, borderRadius: 8, height: 14 },
        style,
        { opacity: t.interpolate({ inputRange: [0, 1], outputRange: [0.45, 1] }) },
      ]}
    />
  );
}

/** A few shimmering lines, like a paragraph that's about to appear. */
export function ShimmerText({ lines = 3 }: { lines?: number }) {
  return (
    <View style={{ gap: 10 }}>
      {Array.from({ length: lines }, (_, i) => (
        <Shimmer key={i} style={{ width: i === lines - 1 ? '62%' : '100%' }} />
      ))}
    </View>
  );
}

/** Gently breathes forever: the recording dot. */
export function Pulse({ style }: { style?: StyleProp<ViewStyle> }) {
  const t = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(t, { toValue: 1, duration: 650, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
        Animated.timing(t, { toValue: 0, duration: 650, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [t]);
  return (
    <Animated.View
      style={[
        style,
        {
          opacity: t.interpolate({ inputRange: [0, 1], outputRange: [1, 0.45] }),
          transform: [{ scale: t.interpolate({ inputRange: [0, 1], outputRange: [1, 1.35] }) }],
        },
      ]}
    />
  );
}

/** Three bouncing dots: the friend is typing. */
export function TypingDots() {
  const dots = useRef([0, 1, 2].map(() => new Animated.Value(0))).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.stagger(
        140,
        dots.map((d) =>
          Animated.sequence([
            Animated.timing(d, { toValue: 1, duration: 260, easing: Easing.out(Easing.quad), useNativeDriver: true }),
            Animated.timing(d, { toValue: 0, duration: 260, easing: Easing.in(Easing.quad), useNativeDriver: true }),
          ]),
        ),
      ),
    );
    loop.start();
    return () => loop.stop();
  }, [dots]);
  return (
    <View style={styles.dots} accessibilityLabel="Typing">
      {dots.map((d, i) => (
        <Animated.View
          key={i}
          style={[
            styles.dot,
            {
              opacity: d.interpolate({ inputRange: [0, 1], outputRange: [0.35, 1] }),
              transform: [{ translateY: d.interpolate({ inputRange: [0, 1], outputRange: [0, -6] }) }],
            },
          ]}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  dots: { flexDirection: 'row', gap: 6, paddingVertical: 10 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.text },
});

/**
 * false on a screen's first frame, true right after. Heavy details (a 54-bar waveform…) wait for it, so
 * a new screen slides in at once and fills in during the slide instead of making the tap wait.
 */
export function useAfterFirstFrame(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(id);
  }, []);
  return ready;
}
