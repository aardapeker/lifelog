import { Accelerometer } from 'expo-sensors';
import { usePathname } from 'expo-router';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AppState, Image, KeyboardAvoidingView, Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { captureScreen } from 'react-native-view-shot';
import { appBuild, deviceKind, getBugToken, sendBug } from '../lib/bugReport';
import { colors, fonts, glassField, inputColors, radius } from '../lib/theme';
import Ionicons from './Icon';
import { haptic } from './motion';
import { PillButton, StatusLine, type Status } from './ui';

/*
 * 🐞 Report a bug, from anywhere: shake the phone (once a Notion token is saved in Settings → Privacy), or the
 * button there. The screen you were on is photographed first, then a sheet asks what happened, and it all goes
 * to the "Lifelog bugs" database in your Notion (lib/bugReport), where Claude picks it up.
 */

// ---- open from anywhere ----
type Open = { shot: string | null } | null;
let opened: Open = null;
const listeners = new Set<() => void>();
const set = (o: Open) => {
  opened = o;
  listeners.forEach((l) => l());
};
const useOpened = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => opened,
  );

/** Opens the report sheet; with `screenshot`, the current screen is photographed first. */
export async function openBugReport(screenshot = true) {
  if (opened) return;
  let shot: string | null = null;
  if (screenshot) shot = await captureScreen({ format: 'jpg', quality: 0.8, result: 'tmpfile' }).catch(() => null);
  haptic.tick();
  set({ shot });
}

// ---- shake to report ----
const shakeListeners = new Set<() => void>();
/** Settings calls this after saving or removing the token: shaking works only with one. */
export function refreshShake() {
  shakeListeners.forEach((l) => l());
}

const SHAKE_G = 2.2; // a firm shake, not walking or a bumpy servis ride
const SHAKES = 3; // jolts…
const WITHIN_MS = 1000; // …this close together

function useShakeToReport() {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    const check = () => getBugToken().then((t) => setEnabled(!!t)).catch(() => setEnabled(false));
    check();
    shakeListeners.add(check);
    return () => void shakeListeners.delete(check);
  }, []);
  // listening only while the app is in front (a sensor in the background costs battery)
  const [active, setActive] = useState(AppState.currentState === 'active');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setActive(s === 'active'));
    return () => sub.remove();
  }, []);
  const jolts = useRef<number[]>([]);
  useEffect(() => {
    if (!enabled || !active) return;
    Accelerometer.setUpdateInterval(100);
    const sub = Accelerometer.addListener(({ x, y, z }) => {
      if (Math.sqrt(x * x + y * y + z * z) < SHAKE_G) return;
      const now = Date.now();
      jolts.current = [...jolts.current.filter((t) => now - t < WITHIN_MS), now];
      if (jolts.current.length >= SHAKES) {
        jolts.current = [];
        openBugReport().catch(() => {});
      }
    });
    return () => sub.remove();
  }, [enabled, active]);
}

/** Mounted once, in the root layout. */
export function BugReporter() {
  useShakeToReport();
  const open = useOpened();
  const page = usePathname();
  const insets = useSafeAreaInsets();
  const [text, setText] = useState('');
  const [shot, setShot] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const [where, setWhere] = useState('');
  useEffect(() => {
    if (!open) return;
    setShot(open.shot);
    setWhere(page); // the page under the sheet, when it opened
    setStatus({ kind: 'idle' });
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const close = () => set(null);
  const sent = status.kind === 'ok';
  const send = async () => {
    if (!text.trim()) return setStatus({ kind: 'err', msg: 'Say what happened first.' });
    setStatus({ kind: 'busy' });
    try {
      await sendBug({ title: '', text, page: where, screenshot: shot });
      haptic.success();
      setText('');
      setStatus({ kind: 'ok', msg: "✅ Sent to your Notion. Claude looks at it on Monday, Wednesday or Friday, and asks you before pushing a fix." });
    } catch (e) {
      setStatus({ kind: 'err', msg: e instanceof Error ? e.message : String(e) });
    }
  };

  return (
    <Modal visible={!!open} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={close}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
        <Pressable style={styles.backdrop} onPress={close} accessibilityLabel="Close">
          <Pressable style={[styles.sheet, { paddingBottom: insets.bottom + 16 }]} onPress={() => {}}>
            <View style={styles.handle} />
            <Text style={styles.title}>🐞 Report a bug</Text>
            <Text style={styles.meta}>
              {where || '/'} · v{appBuild()} · {deviceKind()}
            </Text>

            {!sent && (
              <>
                <View style={styles.row}>
                  {shot ? (
                    <View>
                      <Image source={{ uri: shot }} style={styles.shot} resizeMode="cover" />
                      <Pressable style={styles.remove} onPress={() => setShot(null)} hitSlop={8} accessibilityLabel="Leave the screenshot out">
                        <Ionicons name="close" size={14} color={colors.accentText} />
                      </Pressable>
                    </View>
                  ) : null}
                  <TextInput
                    style={styles.input}
                    placeholder={'What happened? What did you expect?\nE.g. "Tapped ☰ twice, the list opened twice."'}
                    placeholderTextColor={colors.muted}
                    value={text}
                    onChangeText={setText}
                    multiline
                    autoFocus
                    textAlignVertical="top"
                    {...inputColors}
                  />
                </View>
                {shot && <Text style={styles.note}>The screenshot goes along (only to your Notion). Tap × if it shows something private.</Text>}
              </>
            )}

            <StatusLine status={status} />
            <View style={styles.buttons}>
              {sent ? (
                <PillButton label="Done" onPress={close} full />
              ) : (
                <>
                  <PillButton label="Cancel" onPress={close} ghost />
                  <PillButton label="Send" onPress={send} disabled={status.kind === 'busy'} style={{ flex: 1 }} />
                </>
              )}
            </View>
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-end' },
  sheet: { width: '100%', maxWidth: 640, alignSelf: 'center', backgroundColor: colors.surface, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, paddingHorizontal: 20, paddingTop: 10 },
  handle: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: colors.line, marginBottom: 12 },
  title: { fontFamily: fonts.display, fontSize: 20, color: colors.text },
  meta: { fontFamily: fonts.sansRegular, fontSize: 12, color: colors.muted, marginTop: 4, marginBottom: 14 },
  row: { flexDirection: 'row', gap: 12 },
  shot: { width: 84, height: 150, borderRadius: radius.sm, backgroundColor: colors.raised },
  remove: { position: 'absolute', top: 5, right: 5, width: 22, height: 22, borderRadius: 11, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' },
  input: { flex: 1, minHeight: 150, ...glassField, borderRadius: radius.sm, padding: 12, fontFamily: fonts.sansRegular, fontSize: 15, lineHeight: 22, color: colors.text },
  note: { fontFamily: fonts.sansRegular, fontSize: 12, lineHeight: 17, color: colors.muted, marginTop: 8 },
  buttons: { flexDirection: 'row', gap: 10, marginTop: 14 },
});
