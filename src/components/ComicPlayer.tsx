import { createAudioPlayer, type AudioPlayer } from 'expo-audio';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useRef, useState } from 'react';
import { Animated, AppState, BackHandler, Easing, Image, Modal, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { frame, panelRegions } from '../lib/comicMotion';
import { comicUri, voicePanels, type Comic } from '../lib/comics';
import { useRadio } from '../lib/radioEngine';
import { colors, fonts } from '../lib/theme';
import { playClip, type Talking } from '../lib/tts';
import { closeVideo } from '../lib/videoDock';
import Ionicons from './Icon';
import { PillButton } from './ui';

/*
 * A comic page as a motion comic: the camera glides to each panel and drifts in slowly while the narrator and the
 * characters say it (with the sound effects), a little ukulele underneath, then it pulls back to the whole page.
 * The voices are made the first time (one clip per panel) and kept, so playing it again is free.
 */

const MOVE_MS = 900; // the camera's glide to the next panel
const QUIET_MS = 2600; // a panel where nobody speaks
const AFTER_MS = 700; // a breath after the last word, before moving on
const BED_VOLUME = 0.1;

export function ComicPlayer({ comic, open, onClose }: { comic: Comic; open: boolean; onClose: () => void }) {
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const { width: vw, height: vh } = useWindowDimensions();
  const radio = useRadio();
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [stage, setStage] = useState<{ kind: 'voicing'; done: number; total: number } | { kind: 'playing'; panel: number } | { kind: 'done' } | { kind: 'error'; msg: string }>({
    kind: 'voicing',
    done: 0,
    total: comic.script.panels.length,
  });
  const scale = useRef(new Animated.Value(1)).current;
  const x = useRef(new Animated.Value(0)).current;
  const y = useRef(new Animated.Value(0)).current;
  const run = useRef(0); // which play this is (closing or replaying stops the old one)
  const talk = useRef<Talking | null>(null);
  const bed = useRef<AudioPlayer | null>(null);

  // the picture shown fitted in the view (below the top bar, above the subtitles)
  const viewH = vh - insets.top - insets.bottom - 150;
  const fitted = size ? (() => {
    const k = Math.min(vw / size.w, viewH / size.h);
    return { w: size.w * k, h: size.h * k };
  })() : null;

  useEffect(() => {
    Image.getSize(comicUri(comic.file), (w, h) => setSize({ w, h }), () => setSize({ w: 3, h: 4 }));
  }, [comic.file]);

  const stopSound = () => {
    talk.current?.stop();
    talk.current = null;
    try {
      bed.current?.pause();
      bed.current?.remove();
    } catch {}
    bed.current = null;
  };

  const glide = (to: { scale: number; x: number; y: number }, ms: number) =>
    new Promise<void>((done) =>
      Animated.parallel([
        Animated.timing(scale, { toValue: to.scale, duration: ms, easing: Easing.inOut(Easing.cubic), useNativeDriver: true }),
        Animated.timing(x, { toValue: to.x, duration: ms, easing: Easing.inOut(Easing.cubic), useNativeDriver: true }),
        Animated.timing(y, { toValue: to.y, duration: ms, easing: Easing.inOut(Easing.cubic), useNativeDriver: true }),
      ]).start(() => done()),
    );
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const play = async () => {
    if (!fitted) return;
    const me = ++run.current;
    const still = () => run.current === me;
    stopSound();
    if (radio.phase === 'onair' && !radio.paused) radio.togglePause(); // one thing talking at a time
    closeVideo();
    scale.setValue(1);
    x.setValue(0);
    y.setValue(0);
    let clips: (string | null)[];
    try {
      clips = await voicePanels(db, comic, (done, total) => still() && setStage({ kind: 'voicing', done, total }));
    } catch (e) {
      if (still()) setStage({ kind: 'error', msg: e instanceof Error ? e.message : String(e) });
      return;
    }
    if (!still()) return;
    try {
      const b = createAudioPlayer(require('../../assets/sounds/commercial-bed.mp3'));
      b.loop = true;
      b.volume = BED_VOLUME;
      b.play();
      bed.current = b;
    } catch {}
    const regions = panelRegions(comic.script.panels.length);
    for (let i = 0; i < regions.length; i++) {
      if (!still()) return;
      setStage({ kind: 'playing', panel: i });
      const to = frame(regions[i], fitted.w, fitted.h, vw, viewH);
      await glide(to, MOVE_MS);
      if (!still()) return;
      // a slow drift in while it's said (the motion-comic feel)
      const clip = clips[i];
      const t = clip ? playClip(clip, false) : null;
      talk.current = t;
      const drift = Animated.timing(scale, { toValue: to.scale * 1.07, duration: 8000, easing: Easing.linear, useNativeDriver: true });
      drift.start();
      if (t) await t.done;
      else await wait(QUIET_MS);
      drift.stop();
      if (!still()) return;
      await wait(AFTER_MS);
    }
    if (!still()) return;
    await glide({ scale: 1, x: 0, y: 0 }, MOVE_MS + 300);
    try {
      bed.current?.pause();
    } catch {}
    setStage({ kind: 'done' });
  };

  const close = () => {
    run.current++;
    stopSound();
    onClose();
  };

  // starts when opened (and the picture's size is known)
  useEffect(() => {
    if (open && fitted) play();
    if (!open) {
      run.current++;
      stopSound();
    }
  }, [open, !!fitted]); // eslint-disable-line react-hooks/exhaustive-deps
  // leaving the app stops it; Back closes it
  useEffect(() => {
    if (!open) return;
    const a = AppState.addEventListener('change', (st) => st !== 'active' && close());
    const b = BackHandler.addEventListener('hardwareBackPress', () => {
      close();
      return true;
    });
    return () => {
      a.remove();
      b.remove();
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const panel = stage.kind === 'playing' ? comic.script.panels[stage.panel] : null;
  return (
    <Modal visible={open} animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={close}>
      <View style={styles.screen}>
        <View style={[styles.bar, { paddingTop: insets.top + 8 }]}>
          <Text style={styles.title} numberOfLines={1}>
            {comic.title}
          </Text>
          <Pressable onPress={close} hitSlop={10} accessibilityLabel="Close">
            <Ionicons name="close" size={26} color="#fff" />
          </Pressable>
        </View>
        <View style={[styles.stage, { height: viewH }]}>
          {fitted && (
            <Animated.Image
              source={{ uri: comicUri(comic.file) }}
              style={{ width: fitted.w, height: fitted.h, transform: [{ translateX: x }, { translateY: y }, { scale }] }}
              resizeMode="contain"
            />
          )}
        </View>
        <View style={[styles.under, { paddingBottom: insets.bottom + 16 }]}>
          {stage.kind === 'voicing' && (
            <Text style={styles.line}>
              🎙️ Getting the voices ready… {stage.total ? `${Math.min(stage.done + 1, stage.total)} of ${stage.total}` : ''}
            </Text>
          )}
          {stage.kind === 'error' && <Text style={[styles.line, { color: colors.danger }]}>{stage.msg}</Text>}
          {/* subtitles: what this panel says (handy for reading along) */}
          {panel && (
            <View style={styles.subs}>
              {!!panel.caption && <Text style={styles.caption}>{panel.caption}</Text>}
              {panel.bubbles.map((b, k) => (
                <Text key={k} style={styles.line}>
                  <Text style={styles.who}>{b.who}: </Text>
                  {b.text}
                </Text>
              ))}
            </View>
          )}
          {(stage.kind === 'done' || stage.kind === 'error') && (
            <View style={styles.buttons}>
              <PillButton label="▶ Play again" onPress={play} />
              <PillButton label="Close" ghost onPress={close} />
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#000' },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingBottom: 8 },
  title: { flex: 1, fontFamily: fonts.display, fontSize: 18, color: '#fff' },
  stage: { overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  under: { flex: 1, justifyContent: 'flex-end', paddingHorizontal: 20, gap: 10 },
  subs: { gap: 4 },
  caption: { fontFamily: fonts.sans, fontSize: 14, color: '#FFD84D' },
  line: { fontFamily: fonts.sansRegular, fontSize: 15, lineHeight: 21, color: '#fff' },
  who: { fontFamily: fonts.sans, color: '#9FD3FF' },
  buttons: { flexDirection: 'row', gap: 10 },
});
