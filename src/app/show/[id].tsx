import { router, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useRef, useState } from 'react';
import { Animated, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { GestureDetector, ScrollView } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { GlassArea } from '../../components/Glass';
import Ionicons from '../../components/Icon';
import { haptic, PressScale } from '../../components/motion';
import { ago, ColourWash, duration, showName, useResumeShow, WASH_BASE } from '../../components/radioParts';
import { IconButton, PillButton, StatusLine, type Status } from '../../components/ui';
import { hslToRgb, toHsl } from '../../lib/color';
import { showAlert } from '../../lib/dialog';
import { useRadio, voicedIds } from '../../lib/radioEngine';
import { plain, skinOf } from '../../lib/skins';
import { colors, fonts, frost, radius } from '../../lib/theme';
import { useSwipeToClose } from '../../lib/useSwipeToClose';
import { voicedTalks, voiceMissing } from '../../lib/showVoices';
import { makeOffline, OFFLINE_PLAYLIST, offlineState, openOfflinePlaylist } from '../../lib/offlineShows';

/**
 * A show from Recent shows, before you play it: its songs (and what the hosts said before each), how far you got,
 * whether its voices are saved, and the choice: carry on, start over, or start from any song.
 */
export default function ShowScreen() {
  const { id, prepare } = useLocalSearchParams<{ id: string; prepare?: string }>(); // prepare: a show made 🚗 for the road
  const insets = useSafeAreaInsets();
  const { history, keepShow, forgetShow } = useRadio();
  const play = useResumeShow();
  const close = () => (router.canGoBack() ? router.back() : router.replace('/radio'));
  const swipe = useSwipeToClose(close);
  const h = history.find((x) => x.id === id);
  // airplane mode: is this show's music in the offline playlist?
  const db = useSQLiteContext();
  const [offline, setOffline] = useState<{ on: boolean; playlist: string | null }>({ on: false, playlist: null });
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  // the hosts' voices, talk by talk: which are on the phone (checked again after voicing the missing ones)
  const [voices, setVoices] = useState<Map<number, boolean>>(new Map());
  const [voicing, setVoicing] = useState<{ done: number; total: number } | null>(null);
  const [checked, setChecked] = useState(0);
  useEffect(() => {
    if (h) setVoices(voicedTalks(h.show, h.id));
  }, [h, checked]);
  useEffect(() => {
    offlineState(db)
      .then((st) => setOffline({ on: st.shows.includes(id), playlist: st.playlist }))
      .catch(() => {});
  }, [db, id]);

  // a show made 🚗 for the road: get it ready as soon as its page opens (once)
  const prepared = useRef(false);
  const readyRef = useRef<(() => void) | null>(null); // set below, once the show is known
  useEffect(() => {
    if (prepare !== '1' || !h || prepared.current) return;
    prepared.current = true;
    readyRef.current?.();
  }, [prepare, h]);

  if (!h)
    return (
      <View style={[styles.screen, { paddingTop: insets.top + 20, paddingHorizontal: 20 }]}>
        <IconButton icon="chevron-down" label="Close" onPress={close} />
        <Text style={styles.hint}>This show isn't kept any more.</Text>
      </View>
    );

  const s = h.show;
  const n = s.slots.length;
  const open = !h.done && h.index < n; // stopped halfway: it can carry on
  const skin = skinOf(s.station.key);
  const voiced = voicedIds(history).includes(h.id); // its voices are kept on the phone (saved, or among the newest)
  const talks = [...voices.values()];
  const have = talks.filter(Boolean).length;
  const missing = talks.length - have;
  /** Voices the talks that have none; true when every talk has its voice. */
  const voiceGaps = async (): Promise<boolean> => {
    setStatus({ kind: 'idle' });
    if (!h.kept) keepShow(h.id, true); // voices of a show that isn't kept get cleared away
    let ok = true;
    try {
      await voiceMissing(s, h.id, (done, total) => setVoicing({ done, total }));
    } catch (e) {
      ok = false;
      setStatus({ kind: 'err', msg: e instanceof Error ? e.message : String(e) });
    }
    setVoicing(null);
    setChecked((c) => c + 1);
    return ok;
  };
  /** Everything for airplane mode in one go: the missing voices, then the songs into the offline playlist. */
  const readyForRoad = async () => {
    if (await voiceGaps()) await goOffline();
  };
  readyRef.current = readyForRoad;
  const cover = s.slots[Math.min(h.index, n - 1)]?.track.image ?? s.slots[0]?.track.image;
  const minutes = Math.round(s.slots.reduce((a, x) => a + (x.track.durationMs || 0), 0) / 60_000);
  const startAt = (i: number) => play(h.id, true, i);
  const goOffline = async () => {
    setStatus({ kind: 'busy' });
    try {
      if (!h.kept) keepShow(h.id, true); // its voices stay on the phone
      const res = await makeOffline(db, h.id, s.slots.map((x) => x.track.uri).filter(Boolean));
      setOffline({ on: true, playlist: res.playlist });
      setStatus({ kind: 'idle' });
      if (res.fresh)
        showAlert('One last step, in Spotify', `Lifelog made the playlist "${OFFLINE_PLAYLIST}" in your Spotify. Tap ⬇ Download on it once: from then on, every show you make offline downloads by itself.`, [
          { text: 'Later', style: 'cancel' },
          { text: 'Open Spotify', onPress: () => openOfflinePlaylist(res.playlist) },
        ]);
      else setStatus({ kind: 'ok', msg: res.added ? `Added ${res.added} songs. Spotify downloads them by itself.` : 'Its songs were already there.' });
    } catch (e) {
      setStatus({ kind: 'err', msg: e instanceof Error ? e.message : String(e) });
    }
  };

  return (
    <GestureDetector gesture={swipe.gesture}>
    <Animated.View style={[styles.screen, swipe.style]}>
      <GlassArea>
        {/* the station's colour at the top, fading into black */}
        <ColourWash glow={hslToRgb(toHsl(skin.accent) ?? { h: 280, s: 0.4, l: 0.5 })} />
        <View style={[styles.bar, { paddingTop: insets.top + 8 }]}>
          <IconButton icon="chevron-down" label="Close" onPress={close} />
          <View style={{ flex: 1 }} />
          <IconButton icon={h.kept ? 'bookmark' : 'bookmark-outline'} label={h.kept ? 'Unsave the show' : 'Save the show'} onPress={() => keepShow(h.id, !h.kept)} />
        </View>

        <ScrollView simultaneousWith={swipe.gesture} contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 40 }]} onScroll={swipe.onScroll} scrollEventThrottle={32}>
          {/* the show: its cover, name, station, when, how far you got */}
          <View style={styles.hero}>
            {cover ? <Image source={{ uri: cover }} style={styles.cover} /> : <View style={styles.cover} />}
            <Text style={styles.name}>{showName(s)}</Text>
            <Text style={styles.meta}>
              <Text style={{ color: skin.accent }}>{s.station.name}</Text>
              {` · ${ago(h.savedAt)} · ${n} songs · ${minutes} min`}
            </Text>
            <View style={styles.track}>
              <View style={[styles.heard, { width: `${Math.round((open ? h.index / Math.max(1, n) : 1) * 100)}%`, backgroundColor: skin.accent }]} />
            </View>
            {/* the hosts' voices: one segment a talk, lit when it's voiced and on the phone. Hold it: voice only the
                missing talks (after a slow connection), without touching the Spotify playlist */}
            {talks.length > 0 && (
              <Pressable
                style={styles.voiceBar}
                onLongPress={() => {
                  if (missing === 0 || voicing) return;
                  haptic.tick();
                  voiceGaps();
                }}
                delayLongPress={450}
                hitSlop={{ top: 14, bottom: 14 }}
                accessibilityRole="button"
                accessibilityLabel={`${have} of ${talks.length} talks voiced${missing ? '. Hold to voice the missing ones' : ''}`}
              >
                {talks.map((on, k) => (
                  <View key={k} style={[styles.voiceSeg, { backgroundColor: on ? skin.accent : 'rgba(255,255,255,0.14)' }]} />
                ))}
              </Pressable>
            )}
            <Text style={styles.voices}>
              {voicing
                ? `🎙️ Voicing ${voicing.done + 1} of ${voicing.total}…`
                : missing === 0
                  ? '🎙️ All voices saved: plays without using the daily voice quota.'
                  : `🎙️ ${have} of ${talks.length} talks voiced. Hold the bar to voice just the missing ones, or get it all ready for offline below.`}
            </Text>

          </View>

          {/* the choice */}
          <View style={styles.buttons}>
            {open && <PillButton label={`Resume · song ${h.index + 1} of ${n}`} onPress={() => play(h.id, false)} full />}
            <PillButton label={open ? 'From the start' : 'Play it again'} onPress={() => play(h.id, true)} ghost={open} full />
          </View>

          {/* airplane mode: the songs in a playlist Spotify downloads, the voices kept on the phone */}
          <View style={styles.offline}>
            {!offline.on && missing > 0 ? (
              // on a plane every talk needs its voice on the phone: both in one tap
              <PillButton label={voicing ? `Voicing ${voicing.done + 1} of ${voicing.total}…` : '⬇ Get it ready for offline (voices + songs)'} ghost full onPress={readyForRoad} disabled={!!voicing} />
            ) : offline.on ? (
              <>
                <Text style={styles.offlineText}>
                  {`⬇ Ready for airplane mode: its songs are in "${OFFLINE_PLAYLIST}" in Spotify. Download that playlist once in Spotify, and new songs follow by themselves.`}
                  {missing > 0 && ` ${missing} ${missing === 1 ? 'talk still needs its' : 'talks still need their'} voice.`}
                </Text>
                {offline.playlist && <PillButton label="Open it in Spotify" ghost full onPress={() => openOfflinePlaylist(offline.playlist!)} />}
              </>
            ) : (
              <PillButton label="⬇ Make it playable offline" ghost full onPress={goOffline} />
            )}
            <StatusLine status={status} />
          </View>

          {/* the set list: tap a song to start there, with the hosts' talk before it */}
          <Text style={styles.section}>Set list</Text>
          <Text style={styles.hint}>Tap a song to start the show there, with the hosts' talk before it.</Text>
          <View style={styles.list}>
            {s.slots.map((x, i) => {
              const said = x.talk.find((l) => plain(l.text));
              const here = open && i === h.index;
              return (
                <PressScale key={`${x.track.id}${i}`} scaleTo={0.98} style={[styles.row, i > 0 && styles.divider, here && styles.rowHere]} onPress={() => startAt(i)} accessibilityLabel={`Start at ${x.track.name}`}>
                  {x.track.image ? <Image source={{ uri: x.track.image }} style={styles.thumb} /> : <View style={styles.thumb} />}
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={[styles.song, open && i < h.index && { color: colors.muted }]} numberOfLines={2}>
                      {x.track.name}
                    </Text>
                    <Text style={styles.artist} numberOfLines={2}>
                      {here && <Text style={{ color: skin.accent }}>You stopped here · </Text>}
                      {x.track.artist}
                    </Text>
                    {said && (
                      <Text style={styles.talk} numberOfLines={2}>
                        <Ionicons name={x.label === 'News' ? 'newspaper-outline' : x.label === 'Commercial' ? 'megaphone-outline' : 'mic-outline'} size={12} color={voices.get(i) ? skin.accent : colors.muted} />{' '}
                        {said.speaker}: {plain(said.text)}
                      </Text>
                    )}
                  </View>
                  <Text style={styles.time}>{x.track.durationMs ? duration(x.track.durationMs) : ''}</Text>
                </PressScale>
              );
            })}
          </View>

          <PillButton
            label="Delete the show"
            ghost
            style={{ alignSelf: 'center', marginTop: 24 }}
            onPress={() =>
              showAlert('Delete this show?', h.kept ? 'Its script and voices are deleted from your phone.' : 'It goes from Recent shows.', [
                { text: 'Keep it', style: 'cancel' },
                {
                  text: 'Delete',
                  style: 'destructive',
                  onPress: () => {
                    forgetShow(h.id);
                    close();
                  },
                },
              ])
            }
          />
        </ScrollView>
      </GlassArea>
    </Animated.View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: WASH_BASE },
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingBottom: 8 },
  content: { paddingHorizontal: 20 },
  hero: { alignItems: 'center', gap: 8, marginTop: 6 },
  cover: { width: 168, height: 168, borderRadius: radius.md, backgroundColor: colors.raised, marginBottom: 10 },
  name: { fontFamily: fonts.display, fontSize: 24, lineHeight: 30, letterSpacing: -0.3, color: colors.text, textAlign: 'center' },
  meta: { fontFamily: fonts.sansRegular, fontSize: 14, color: colors.muted, textAlign: 'center' },
  track: { alignSelf: 'stretch', height: 3, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.14)', overflow: 'hidden', marginTop: 6 },
  heard: { height: 3 },
  voices: { fontFamily: fonts.sansRegular, fontSize: 13, lineHeight: 18, color: colors.muted, textAlign: 'center', marginTop: 4 },
  buttons: { gap: 10, marginTop: 20 },
  offline: { gap: 10, marginTop: 10 }, // the buttons above and these: one stack, one gap
  voiceBar: { alignSelf: 'stretch', flexDirection: 'row', gap: 3, marginTop: 10 },
  voiceSeg: { flex: 1, height: 5, borderRadius: 3 },
  offlineText: { fontFamily: fonts.sansRegular, fontSize: 13, lineHeight: 19, color: colors.muted },
  section: { fontFamily: fonts.sansBold, fontSize: 17, color: colors.text, marginTop: 28 },
  hint: { fontFamily: fonts.sansRegular, fontSize: 13, color: colors.muted, marginTop: 4, marginBottom: 12 },
  list: { ...frost, borderRadius: radius.md, paddingHorizontal: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 10, borderRadius: radius.sm },
  rowHere: { backgroundColor: 'rgba(255,255,255,0.08)' },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: 'rgba(255,255,255,0.12)', borderRadius: 0 },
  thumb: { width: 48, height: 48, borderRadius: 10, backgroundColor: colors.raised },
  song: { fontFamily: fonts.sans, fontSize: 15, color: colors.text },
  artist: { fontFamily: fonts.sansRegular, fontSize: 13, color: colors.muted },
  talk: { fontFamily: fonts.sansRegular, fontSize: 12, color: 'rgba(255,255,255,0.6)', marginTop: 2 },
  time: { fontFamily: fonts.sansRegular, fontSize: 12, color: colors.muted },
});
