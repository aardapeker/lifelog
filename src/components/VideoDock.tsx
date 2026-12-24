import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { AppState, BackHandler, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import { useRadio } from '../lib/radioEngine';
import { closeVideo, growVideo, playerPage, shrinkVideo, useVideoDock } from '../lib/videoDock';
import { colors, fonts } from '../lib/theme';
import Ionicons from './Icon';
import { useBottomSpace } from './MiniPlayer';

/*
 * The app's one video player (lib/videoDock): big, with the video on top and what's playing under it; or a
 * small window in the corner that keeps playing while you use the app. YouTube's player plays the queue (next
 * and previous are in it). It pauses when the app goes to the background (YouTube's rules: no background play),
 * and a video starting pauses a radio show, so they don't talk over each other.
 */

const ORIGIN = 'https://lifelog.app';
const MINI_W = 208;

export function VideoDock() {
  const dock = useVideoDock();
  const insets = useSafeAreaInsets();
  const bottom = useBottomSpace();
  const radio = useRadio();
  const web = useRef<ComponentRef<typeof WebView>>(null);
  const [now, setNow] = useState<{ title: string; author: string; index: number; count: number } | null>(null);

  useEffect(() => setNow(null), [dock?.key]);
  // no playing in the background
  useEffect(() => {
    if (!dock) return;
    const sub = AppState.addEventListener('change', (st) => st !== 'active' && web.current?.injectJavaScript('p && p.pauseVideo && p.pauseVideo(); true;'));
    return () => sub.remove();
  }, [dock]);
  // Back on a big player makes it small (like YouTube), instead of leaving the page under it
  useEffect(() => {
    if (!dock?.big) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      shrinkVideo();
      return true;
    });
    return () => sub.remove();
  }, [dock?.big]);
  // the video starts: a show on the radio pauses
  const radioRef = useRef(radio);
  radioRef.current = radio;
  useEffect(() => {
    if (!dock) return;
    const r = radioRef.current;
    if (r.phase === 'onair' && !r.paused) r.togglePause();
  }, [dock?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!dock) return null;
  const big = dock.big;
  return (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      {big && <View style={styles.backdrop} />}
      <View
        style={
          big
            ? [styles.big, { paddingTop: insets.top + 8 }]
            : [styles.mini, { bottom: bottom + insets.bottom + 10, right: 12, width: MINI_W }]
        }
      >
        {big && (
          <View style={styles.bar}>
            <Pressable onPress={shrinkVideo} hitSlop={10} accessibilityLabel="Make the player small">
              <Ionicons name="chevron-down" size={26} color={colors.text} />
            </Pressable>
            <Text style={styles.barTitle} numberOfLines={1}>
              {dock.title}
            </Text>
            <Pressable onPress={closeVideo} hitSlop={10} accessibilityLabel="Close the video">
              <Ionicons name="close" size={24} color={colors.text} />
            </Pressable>
          </View>
        )}
        <View style={big ? styles.videoBig : styles.videoMini}>
          <WebView
            key={dock.key}
            ref={web}
            source={{ html: playerPage(dock.queue, ORIGIN), baseUrl: ORIGIN }}
            style={styles.web}
            allowsFullscreenVideo
            allowsInlineMediaPlayback
            mediaPlaybackRequiresUserAction={false}
            javaScriptEnabled
            domStorageEnabled
            setSupportMultipleWindows={false}
            originWhitelist={['*']}
            onMessage={(e) => {
              try {
                const m = JSON.parse(e.nativeEvent.data);
                if (m.title !== undefined) setNow({ title: m.title, author: m.author, index: m.index ?? 0, count: m.count ?? 0 });
              } catch {}
            }}
            // only YouTube's player loads here; a tap on its logo or "Watch on YouTube" opens the YouTube app
            onShouldStartLoadWithRequest={(req) => {
              if (req.url.startsWith(ORIGIN) || /youtube(-nocookie)?\.com\/(embed|iframe_api|s\/player)/.test(req.url) || req.url === 'about:blank' || !req.isTopFrame) return true;
              Linking.openURL(req.url).catch(() => {});
              return false;
            }}
          />
          {/* small: a tap anywhere makes it big again (the player's own controls are too small to use there) */}
          {!big && <Pressable style={StyleSheet.absoluteFill} onPress={growVideo} accessibilityLabel="Make the player big" />}
        </View>
        {!big && (
          <Pressable style={styles.miniClose} onPress={closeVideo} hitSlop={8} accessibilityLabel="Close the video">
            <Ionicons name="close" size={14} color="#fff" />
          </Pressable>
        )}
        {big && (
          <View style={styles.info}>
            <Text style={styles.title}>{now?.title || 'Loading…'}</Text>
            {!!now?.author && <Text style={styles.author}>{now.author}</Text>}
            {!!now && now.count > 1 && (
              <Text style={styles.count}>
                {now.index + 1} of {now.count} · next and previous are in the player
              </Text>
            )}
            <Text style={styles.hint}>Swipe back or tap ⌄ and it keeps playing in the corner.</Text>
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: colors.bg },
  big: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  mini: { position: 'absolute', borderRadius: 12, overflow: 'hidden', backgroundColor: '#000', elevation: 12, shadowColor: '#000', shadowOpacity: 0.5, shadowRadius: 12 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingBottom: 10 },
  barTitle: { flex: 1, fontFamily: fonts.sans, fontSize: 16, color: colors.text, textAlign: 'center' },
  videoBig: { width: '100%', aspectRatio: 16 / 9, backgroundColor: '#000' },
  videoMini: { width: '100%', aspectRatio: 16 / 9 },
  web: { flex: 1, backgroundColor: '#000' },
  miniClose: { position: 'absolute', top: 6, right: 6, width: 22, height: 22, borderRadius: 11, backgroundColor: 'rgba(0,0,0,0.65)', alignItems: 'center', justifyContent: 'center' },
  info: { padding: 16, gap: 6, maxWidth: 760, width: '100%', alignSelf: 'center' },
  title: { fontFamily: fonts.display, fontSize: 20, lineHeight: 26, color: colors.text },
  author: { fontFamily: fonts.sans, fontSize: 14, color: colors.muted },
  count: { fontFamily: fonts.sansRegular, fontSize: 13, color: colors.muted },
  hint: { fontFamily: fonts.sansRegular, fontSize: 12, color: colors.muted, marginTop: 8 },
});
