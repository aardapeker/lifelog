import { Inter_400Regular, Inter_400Regular_Italic, Inter_500Medium, Inter_600SemiBold, Inter_700Bold } from '@expo-google-fonts/inter';
import { mainWidth, PANEL_WIDTH, setAppWidth, usePanelOpen, WIDE } from '../lib/appWidth';
import { OnAirView } from './onair';
import { BugReporter } from '../components/BugReporter';
import { VideoDock } from '../components/VideoDock';
import { youTubeId } from '../lib/videoDock';
import { AppState, LayoutAnimation, StyleSheet, useWindowDimensions, View } from 'react-native';
import { loadLateFonts } from '../lib/lateFonts';
import { openWrite } from '../lib/write';
import { useFonts } from 'expo-font';
import * as Notifications from 'expo-notifications';
import { asShown, keepShown, keepTray, openNotification } from '../lib/notify';
import { router, Stack } from 'expo-router';
import { ShareIntentProvider, useShareIntentContext } from 'expo-share-intent';
import * as SplashScreen from 'expo-splash-screen';
import { SQLiteProvider } from 'expo-sqlite';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { DialogHost } from '../components/DialogHost';
import { mark } from '../lib/perf';
import { isBackupFileName } from '../lib/backup';
import { clearCrash, lastCrash, nativeCrash } from '../lib/crashLog';
import { showCrash } from '../lib/crashReport';
import { RadioProvider, useRadio } from '../lib/radioEngine';
import { setPendingBackup, setPendingShare } from '../lib/share';
import { useSQLiteContext } from 'expo-sqlite';
import { syncBackgroundTask } from '../lib/autonomy';
import { LockGate } from '../components/LockGate';
import { DB_NAME, getSetting, migrate } from '../lib/db';
import { haptic } from '../components/motion';
import { colors } from '../lib/theme';

// keep the logo on screen until fonts are ready, so there's no blank flash
SplashScreen.preventAutoHideAsync().catch(() => {});

// show check-ins even while the app is open
Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
});

/** Something was shared into Lifelog from another app: open a new entry with it. */
function ShareHandler() {
  const { hasShareIntent, shareIntent, resetShareIntent } = useShareIntentContext();
  useEffect(() => {
    if (!hasShareIntent) return;
    // a backup file shared from the Drive app: restore it instead of making an entry
    const backup = shareIntent.files?.find((f) => isBackupFileName(f.fileName));
    if (backup) {
      setPendingBackup({ uri: backup.path, name: backup.fileName });
      resetShareIntent();
      setTimeout(() => router.push('/restore'), 300);
      return;
    }
    // a YouTube video shared from the YouTube app: into My YouTube instead of a new entry
    const shared = (shareIntent.text ?? shareIntent.webUrl ?? '').trim();
    if (!shareIntent.files?.length && youTubeId(shared) && /youtu\.?be/i.test(shared)) {
      resetShareIntent();
      setTimeout(() => router.push({ pathname: '/videos', params: { add: shared } }), 300);
      return;
    }
    const image = shareIntent.files?.find((f) => f.mimeType?.startsWith('image/'));
    setPendingShare({ text: (shareIntent.text ?? shareIntent.webUrl ?? '').trim(), imageUri: image?.path ?? null });
    resetShareIntent();
    setTimeout(() => openWrite({ shared: true }), 300);
  }, [hasShareIntent, shareIntent, resetShareIntent]);
  return null;
}

/** Registers (or removes) the Android background task to match Settings → On Its Own. */
function BackgroundSync() {
  const db = useSQLiteContext();
  useEffect(() => {
    getSetting(db, 'haptics', '1').then((v) => haptic.setEnabled(v === '1')).catch(() => {});
    // not during the start (it was one of the hiccups right after unlocking): it only has to happen sometime
    const t = setTimeout(() => syncBackgroundTask(db).catch((e) => console.warn('background task registration failed', e)), 4000);
    return () => clearTimeout(t);
  }, [db]);
  return null;
}

/**
 * The pages you swipe down to close (player, playlist, a show, notifications): they slide up over the page you
 * came from and keep it drawn underneath, so a swipe drags the sheet off it, like a music app's player (not
 * off a blank grey screen).
 */
const SHEET = { animation: 'slide_from_bottom', presentation: 'transparentModal', contentStyle: { backgroundColor: 'transparent' } } as const;

export default function RootLayout() {
  // only the app's own Inter before the first screen; the stations' and Bug Arena's fonts come later (lib/lateFonts)
  const [loaded] = useFonts({ Inter_400Regular, Inter_400Regular_Italic, Inter_500Medium, Inter_600SemiBold, Inter_700Bold });

  useEffect(() => {
    if (!loaded) return;
    mark('fonts loaded');
    SplashScreen.hideAsync().catch(() => {});
    requestAnimationFrame(() => mark('first screen drawn'));
    const t = setTimeout(loadLateFonts, 2500);
    return () => clearTimeout(t);
  }, [loaded]);

  // Lifelog closed because of an error last time: say what it was (screenshot it for a fix)
  useEffect(() => {
    if (!loaded) return;
    // a few seconds in, not during the start: reading Android's exit records takes a moment
    const t = setTimeout(() => {
      const native = nativeCrash(); // crashes inside Android (the JS log can't see those)
      const crash = native ? null : lastCrash();
      if (crash) clearCrash();
      if (!native && (!crash || Date.now() - crash.at > 2 * 86_400_000)) return;
      const report = native ?? `${crash!.message}\n\n${crash!.where}\n\n${new Date(crash!.at).toLocaleString()}`;
      showCrash(native ? 'Lifelog closed last time (Android)' : 'Lifelog closed last time', report).catch(() => {});
    }, 3000);
    return () => clearTimeout(t);
  }, [loaded]);

  // tapping a check-in opens the chat, a day-off reminder the plan, a Read the article
  useEffect(() => {
    if (!loaded) return;
    // the same place the 🔔 inbox opens (see notify.ts). A tap from the lock screen reaches the app before it's in
    // front: the move waits until it is (going somewhere while still behind the lock screen is asking for trouble)
    const whenInFront = (go: () => void) => {
      if (AppState.currentState === 'active') return void setTimeout(go, 300);
      const sub = AppState.addEventListener('change', (st) => {
        if (st !== 'active') return;
        sub.remove();
        setTimeout(go, 300);
      });
    };
    const handle = (n: Notifications.Notification | undefined) => {
      if (!n) return;
      const shown = asShown(n);
      keepShown([shown]).finally(() => whenInFront(() => openNotification(shown.data, shown)));
    };
    handle(Notifications.getLastNotificationResponse()?.notification);
    const tapped = Notifications.addNotificationResponseReceivedListener((r) => handle(r.notification));
    // a friend's message that showed but went missing in the app is put back (notify.ts keepShown)
    const arrived = Notifications.addNotificationReceivedListener((n) => void keepShown([asShown(n)]));
    keepTray();
    const front = AppState.addEventListener('change', (st) => st === 'active' && void keepTray());
    return () => {
      tapped.remove();
      arrived.remove();
      front.remove();
    };
  }, [loaded]);

  if (!loaded) return null;

  return (
    // Gesture Handler's root: the swipe-down-to-close pages use its pan (it works over a scroll view, a PanResponder didn't)
    <GestureHandlerRootView style={{ flex: 1 }}>
    <ShareIntentProvider>
    <SQLiteProvider
      databaseName={DB_NAME}
      onInit={async (db) => {
        mark('database opening');
        await migrate(db);
        mark('database ready');
      }}
    >
      <StatusBar style="light" />
      <RadioProvider>
      <LockGate>
      <ShareHandler />
      <BackgroundSync />
      {/* a landscape tablet: the app, and the player as a panel on the right while a show is on (lib/appWidth) */}
      <Shell>
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: colors.bg },
          animation: 'slide_from_right',
          animationDuration: 280,
        }}
      >
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="milestone/[id]" options={{ animation: 'slide_from_bottom' }} />
        <Stack.Screen name="entry/[id]" options={{ animation: 'fade_from_bottom' }} />
        <Stack.Screen name="note/[id]" options={{ animation: 'none' }} />
        <Stack.Screen name="recap/[id]" />
        <Stack.Screen name="wrapped/[month]" />
        <Stack.Screen name="comics/[id]" />
        <Stack.Screen name="videos" />
        <Stack.Screen name="arena/index" />
        <Stack.Screen name="groceries" />
        <Stack.Screen name="studio/index" />
        <Stack.Screen name="studio/[id]" />
        <Stack.Screen name="radar/index" />
        <Stack.Screen name="radar/today" />
        <Stack.Screen name="radar/settings" />
        <Stack.Screen name="radar/item/[id]" options={{ animation: 'fade_from_bottom' }} />
        <Stack.Screen name="arena/play" options={{ animation: 'slide_from_bottom', gestureEnabled: false }} />
        <Stack.Screen name="station/[key]" />
        <Stack.Screen name="onair" options={SHEET} />
        <Stack.Screen name="playlist" options={SHEET} />
        <Stack.Screen name="show/[id]" options={SHEET} />
        <Stack.Screen name="goal/[id]" />
        <Stack.Screen name="person/[name]" />
        <Stack.Screen name="plan/[day]" />
        <Stack.Screen name="chats" />
        <Stack.Screen name="read/[id]" options={{ animation: 'fade_from_bottom' }} />
        <Stack.Screen name="research/[id]" options={{ animation: 'fade_from_bottom' }} />
        <Stack.Screen name="restore" options={{ animation: 'slide_from_bottom' }} />
        <Stack.Screen name="spotify-auth" options={{ animation: 'none' }} />
        <Stack.Screen name="you" />
        <Stack.Screen name="settings/[section]" />
        <Stack.Screen name="inbox" options={SHEET} />
        <Stack.Screen name="welcome" options={{ presentation: 'fullScreenModal', animation: 'fade' }} />
      </Stack>
      </Shell>
      {/* every popup in the app (lib/dialog's showAlert) */}
      {/* the video that keeps playing in the corner (lib/videoDock) */}
      <VideoDock />
      <DialogHost />
      {/* 🐞 shake (or Settings → Privacy) to report a bug to your Notion */}
      <BugReporter />
      </LockGate>
      </RadioProvider>
    </SQLiteProvider>
    </ShareIntentProvider>
    </GestureHandlerRootView>
  );
}

/**
 * Spotify on a tablet: on a wide screen, while a show is on, the On Air player is a panel on the right and the app
 * keeps the rest. Otherwise the app fills the screen.
 */
/** The panel's slide: the app widens as the player slides off to the right (and back), drawn natively. */
const SLIDE_MS = 300;
const SLIDE = LayoutAnimation.create(SLIDE_MS, LayoutAnimation.Types.easeInEaseOut, LayoutAnimation.Properties.opacity);

function Shell({ children }: { children: ReactNode }) {
  const { width } = useWindowDimensions();
  const { phase } = useRadio();
  const open = usePanelOpen();
  const panel = width >= WIDE && open && phase !== 'pick';
  const main = mainWidth(width, panel);
  useEffect(() => setAppWidth(main), [main]);
  // opening or closing slides; turning the tablet doesn't (the whole screen is redrawn then anyway)
  const was = useRef({ panel, width });
  if (was.current.panel !== panel && was.current.width === width) LayoutAnimation.configureNext(SLIDE);
  was.current = { panel, width };
  // the player stays drawn while it slides away, then goes
  const [drawn, setDrawn] = useState(panel);
  useEffect(() => {
    if (panel) return setDrawn(true);
    const t = setTimeout(() => setDrawn(false), SLIDE_MS + 50);
    return () => clearTimeout(t);
  }, [panel]);
  return (
    <View style={styles.room}>
      <View style={styles.main}>{children}</View>
      {/* always there, 0 wide when closed: the width is what slides (the player inside keeps its own width,
          so it moves out to the right instead of getting squeezed) */}
      <View style={[styles.panel, { width: panel ? PANEL_WIDTH : 0 }, panel && styles.panelEdge]}>
        {(panel || drawn) && (
          <View style={styles.panelInner}>
            <OnAirView panel />
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  room: { flex: 1, flexDirection: 'row', backgroundColor: colors.bg },
  main: { flex: 1 },
  panel: { overflow: 'hidden' },
  panelEdge: { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: 'rgba(255,255,255,0.12)' },
  panelInner: { width: PANEL_WIDTH, flex: 1 },
});
