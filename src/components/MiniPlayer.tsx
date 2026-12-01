import Ionicons from './Icon';
import { router } from 'expo-router';
import { useRef } from 'react';
import { Image, PanResponder, Pressable, StyleSheet, Text, View } from 'react-native';
import { useRadio, useRadioDock } from '../lib/radioEngine';
import { colors, radius, TAB_BAR_SPACE } from '../lib/theme';
import { FadeIn, PressScale } from './motion';
import { FrostedGlass, Glass, type BlurTarget } from './Glass';
import { Marquee } from './Marquee';
import { skinOf } from '../lib/skins';
import { useLateFonts } from '../lib/lateFonts';
import { displayCaps } from '../lib/songText';
import { EqBars } from './Pixels';
import { openPlayer, usePanelOpen, useWide } from '../lib/appWidth';

export const MINI_HEIGHT = 70;

/** Bottom padding for a tab screen's list: room for the tab bar, plus the docked radio when it's showing. */
export function useBottomSpace(): number {
  const { phase, miniCollapsed } = useRadioDock();
  const wide = useWide(); // a wide screen: in the panel, or beside the tabs; never stacked on them
  return TAB_BAR_SPACE + (phase === 'onair' && !miniCollapsed && !wide ? MINI_HEIGHT : 0);
}

/** A wide screen with the player panel open: the show is right there, no mini player. */
function usePlayerInPanel(): boolean {
  const wide = useWide();
  const open = usePanelOpen();
  return wide && open;
}

/**
 * The show, docked above the tab bar while it's on air (like a music app's mini player):
 * cover, song, who's talking, ⏮ ⏯ ⏭, and a thin progress line. Tap it to open the full Radio,
 * swipe it down to fold it into a small round cover; tap that to bring it back.
 */
/** `beside`: next to the tabs on a wide screen (like Spotify on a tablet), not stacked on top of them. */
export function MiniPlayer({ blurTarget, beside = false }: { blurTarget?: BlurTarget | null; beside?: boolean } = {}) {
  const { phase, show, current, index, paused, speaking, progress, togglePause, skip, previous, miniCollapsed, setMiniCollapsed } =
    useRadio();
  const swipe = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dy) > 12 && Math.abs(g.dy) > Math.abs(g.dx),
      onPanResponderRelease: (_, g) => {
        if (g.dy > 25) setMiniCollapsed(true);
      },
    }),
  ).current;
  useLateFonts(); // the display's font comes in a moment after start
  const inPanel = usePlayerInPanel();
  if (phase !== 'onair' || !show || !current || inPanel) return null;

  if (miniCollapsed) {
    return (
      <View style={[styles.bubbleRow, beside && { marginBottom: 0 }]} pointerEvents="box-none">
        <PressScale onPress={() => setMiniCollapsed(false)} scaleTo={0.9} accessibilityLabel="Show the radio player">
          <Glass radius={26} style={styles.bubble}>
            {current.track.image ? (
              <Image source={{ uri: current.track.image }} style={styles.bubbleCover} />
            ) : (
              <Text>{show.station.emoji}</Text>
            )}
            <Ionicons name={paused ? 'pause' : 'musical-notes'} size={14} color={colors.text} style={styles.bubbleIcon} />
          </Glass>
        </PressScale>
      </View>
    );
  }

  // the display, like a car stereo's: the station's colour, glowing on black, the song scrolling by
  const lit = skinOf(show.station.key).accent;
  const line = displayCaps(`${current.track.name} · ${current.track.artist}`); // SİL BAŞTAN, but ROBIN SCHULZ

  return (
    <FadeIn from={20}>
      <View {...swipe.panHandlers}>
      {/* frosted like the tab bar under it when the page can be blurred: on plain glass the journal's text
          showed through, right behind the display's letters */}
      <Shell target={blurTarget ?? null} beside={beside}>
        <Pressable style={styles.main} onPress={() => openPlayer()} accessibilityLabel="Open the radio">
          {current.track.image ? (
            // the real cover (dithered into the display's dots it looked like a broken TV, Arda said)
            <Image source={{ uri: current.track.image }} style={styles.cover} />
          ) : (
            <View style={[styles.cover, styles.coverEmpty]}>
              <Text>{show.station.emoji}</Text>
            </View>
          )}
          <View style={styles.lcd}>
            <Marquee key={line} text={line} style={[styles.lcdText, { color: lit, textShadowColor: lit }]} />
            <View style={styles.lcdRow}>
              <Text style={[styles.lcdSmall, { color: lit }]}>FM {show.station.freq}</Text>
              <EqBars color={lit} playing={!paused} talking={speaking} />
              {speaking && <Text style={[styles.lcdSmall, styles.lcdMic, { color: lit, borderColor: lit }]}>MIC</Text>}
              <Text style={[styles.lcdSmall, { color: lit }]}>
                {index + 1}/{show.slots.length}
              </Text>
            </View>
          </View>
        </Pressable>
        <View style={styles.buttons}>
          <Btn icon="play-skip-back" label="Previous" onPress={previous} />
          <Btn icon={paused ? 'play' : 'pause'} label={paused ? 'Play' : 'Pause'} onPress={togglePause} big />
          <Btn icon="play-skip-forward" label="Next" onPress={skip} />
        </View>
        <View style={styles.track}>
          <View style={[styles.fill, { width: `${Math.round(Math.min(1, progress) * 100)}%`, backgroundColor: lit }]} />
        </View>
      </Shell>
      </View>
    </FadeIn>
  );
}

function Shell({ target, beside, children }: { target: BlurTarget | null; beside: boolean; children: React.ReactNode }) {
  const style = [styles.bar, beside && styles.barBeside];
  return target ? (
    <FrostedGlass target={target} radius={radius.md} style={style}>
      {children}
    </FrostedGlass>
  ) : (
    <Glass radius={radius.md} style={style}>
      {children}
    </Glass>
  );
}

function Btn({ icon, label, onPress, big }: { icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void; big?: boolean }) {
  return (
    <PressScale onPress={onPress} scaleTo={0.85} hitSlop={8} accessibilityLabel={label} style={styles.btn}>
      <Ionicons name={icon} size={big ? 26 : 20} color={colors.text} />
    </PressScale>
  );
}

const styles = StyleSheet.create({
  bubbleRow: { alignItems: 'flex-end', marginBottom: 10 },
  bubble: { width: 52, height: 52, alignItems: 'center', justifyContent: 'center' },
  bubbleCover: { width: 44, height: 44, borderRadius: 22 },
  bubbleIcon: { position: 'absolute', right: 4, bottom: 4 },
  bar: { flexDirection: 'row', alignItems: 'center', paddingLeft: 8, paddingRight: 6, paddingVertical: 8, marginBottom: 10 },
  barBeside: { marginBottom: 0 }, // in a row with the tabs, level with them
  main: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10 },
  cover: { width: 42, height: 42, borderRadius: 10 },
  coverEmpty: { backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' },
  // the car-stereo display: a dot-matrix font, the letters glowing in the station's colour, straight on the
  // player's glass (a dark window behind them looked like sunglasses on the glass, Arda said)
  lcd: { flex: 1 },
  lcdText: { fontFamily: 'VT323_400Regular', fontSize: 21, lineHeight: 22, textShadowRadius: 8, textShadowOffset: { width: 0, height: 0 } },
  lcdRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  lcdSmall: { fontFamily: 'VT323_400Regular', fontSize: 15, lineHeight: 15, opacity: 0.7 },
  lcdMic: { borderWidth: 1, borderRadius: 3, paddingHorizontal: 3, opacity: 1 },
  buttons: { flexDirection: 'row', alignItems: 'center' },
  btn: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center' },
  track: { position: 'absolute', left: 14, right: 14, bottom: 3, height: 2, borderRadius: 1, backgroundColor: colors.line },
  fill: { height: 2, borderRadius: 1, backgroundColor: colors.text },
});
