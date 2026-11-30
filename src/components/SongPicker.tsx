import { playlistTracks, previewOf, searchPlaylists, type DzPlaylist, type DzTrack } from '../lib/deezer';
import { onSpotify } from '../lib/playlistPick';
import { cleanTitle } from '../lib/songInfo';
import { isrcOf } from '../lib/spotify';
import { stopPreview, usePreview } from '../radar/components/Preview';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Animated, Image, Keyboard, Modal, Pressable, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { FlatList, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { searchTracks, spotifyLikedSongs, type Track } from '../lib/spotify';
import { colors, fonts, frost, inputColors, radius, glassField } from '../lib/theme';
import { useKeyboardHeight } from '../lib/useKeyboardVisible';
import { useSwipeToClose } from '../lib/useSwipeToClose';
import Ionicons from './Icon';
import { haptic } from './motion';

/*
 * Pick a song: search Spotify (or paste a Spotify link), browse a public playlist (Deezer's: Spotify no longer shows
 * apps what's inside playlists you don't own), or one of your Liked Songs. A playlist's song is played on Spotify:
 * the same song is found there (lib/playlistPick), and one Spotify doesn't have is skipped, saying so.
 * Used for "＋ Add a song" on the show's list and for live requests in the player.
 */

type Tab = 'search' | 'playlists' | 'liked';
type DzState = 'finding' | 'added' | 'missing';
const TAB_LABEL: Record<Tab, string> = { search: '🔍 Songs', playlists: '📀 Playlists', liked: '❤️ Liked' };

/**
 * `multi`: stays open after a pick (like adding songs to a Spotify playlist): every + turns into ✓ and
 * Done closes it. `chosen`: songs already in the list, shown as ✓ from the start.
 * Tapping a cover plays a 30-second preview (Deezer), to check a song you don't know before adding it.
 */
export function SongPicker({
  visible,
  title,
  onPick,
  onClose,
  multi = false,
  chosen,
}: {
  visible: boolean;
  title: string;
  onPick: (t: Track) => void;
  onClose: () => void;
  multi?: boolean;
  chosen?: ReadonlySet<string>;
}) {
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardHeight(); // the sheet sits on top of the keyboard, not under it
  const { height: screen } = useWindowDimensions();
  const [tab, setTab] = useState<Tab>('search');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Track[]>([]);
  const [liked, setLiked] = useState<Track[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const asked = useRef(0);
  const [added, setAdded] = useState<Set<string>>(new Set()); // picked while this sheet is open
  const pv = usePreview('picker');
  const isIn = (t: Track) => added.has(t.id) || !!chosen?.has(t.id);
  // playlists: the search, the one opened, its songs and how each pick went
  const [plQuery, setPlQuery] = useState('');
  const [playlists, setPlaylists] = useState<DzPlaylist[]>([]);
  const [opened, setOpened] = useState<DzPlaylist | null>(null);
  const [plSongs, setPlSongs] = useState<DzTrack[] | null>(null);
  const [dzState, setDzState] = useState<Map<number, DzState>>(new Map());
  const [note, setNote] = useState('');
  const [addingAll, setAddingAll] = useState(false);
  const markDz = (id: number, st: DzState) => setDzState((m) => new Map(m).set(id, st));

  // search as you type (a moment after the last key, and only the newest answer counts)
  useEffect(() => {
    if (!visible || tab !== 'search') return;
    const q = query.trim();
    if (!q) return setResults([]);
    const n = ++asked.current;
    const t = setTimeout(() => {
      setBusy(true);
      setError('');
      searchTracks(q)
        .then((r) => n === asked.current && setResults(r))
        .catch((e) => n === asked.current && setError(e instanceof Error ? e.message : String(e)))
        .finally(() => n === asked.current && setBusy(false));
    }, 400);
    return () => clearTimeout(t);
  }, [query, tab, visible]);

  useEffect(() => {
    if (visible && tab === 'liked' && liked === null) spotifyLikedSongs(db).then(setLiked).catch(() => setLiked([]));
  }, [visible, tab, liked, db]);

  // playlists: searched as you type, like songs
  useEffect(() => {
    if (!visible || tab !== 'playlists' || opened) return;
    const q = plQuery.trim();
    if (!q) return setPlaylists([]);
    const n = ++asked.current;
    const t = setTimeout(() => {
      setBusy(true);
      setError('');
      searchPlaylists(q)
        .then((r) => n === asked.current && setPlaylists(r))
        .catch((e) => n === asked.current && setError(e instanceof Error ? e.message : String(e)))
        .finally(() => n === asked.current && setBusy(false));
    }, 400);
    return () => clearTimeout(t);
  }, [plQuery, tab, visible, opened]);

  const openPlaylist = (pl: DzPlaylist) => {
    Keyboard.dismiss();
    setOpened(pl);
    setPlSongs(null);
    setNote('');
    playlistTracks(pl.id)
      .then(setPlSongs)
      .catch((e) => {
        setPlSongs([]);
        setError(e instanceof Error ? e.message : String(e));
      });
  };

  /** A playlist's song: found on Spotify, then picked like any other; skipped (and said so) if Spotify hasn't it. */
  const pickDz = async (t: DzTrack): Promise<boolean> => {
    const st = dzState.get(t.id);
    if (st === 'finding' || st === 'added' || st === 'missing') return st === 'added';
    markDz(t.id, 'finding');
    const found = await onSpotify(t).catch(() => null);
    if (!found) {
      markDz(t.id, 'missing');
      return false;
    }
    markDz(t.id, 'added');
    pick(found);
    return true;
  };
  const addAll = async () => {
    if (!plSongs || addingAll) return;
    setAddingAll(true);
    setNote('');
    const missing: string[] = [];
    let n = 0;
    for (const t of plSongs) {
      if (dzState.get(t.id) === 'added') continue;
      if (await pickDz(t)) n++;
      else missing.push(t.title);
    }
    setAddingAll(false);
    setNote(
      `Added ${n} ${n === 1 ? 'song' : 'songs'}` +
        (missing.length ? `. Not on Spotify, skipped: ${missing.slice(0, 3).join(', ')}${missing.length > 3 ? ` and ${missing.length - 3} more` : ''}.` : '.'),
    );
  };

  const close = () => {
    stopPreview();
    setQuery('');
    setResults([]);
    setError('');
    setAdded(new Set());
    setPlQuery('');
    setPlaylists([]);
    setOpened(null);
    setPlSongs(null);
    setDzState(new Map());
    setNote('');
    onClose();
  };
  const pick = (t: Track) => {
    haptic.tick();
    if (!multi) {
      close();
      return onPick(t);
    }
    if (isIn(t)) return; // already on the list
    onPick(t);
    setAdded((a) => new Set(a).add(t.id));
  };
  const list = tab === 'search' ? results : (liked ?? []);
  // swipe the sheet down to close it, like the player (it stays mounted: back up when it opens again)
  const swipe = useSwipeToClose(close);
  useEffect(() => {
    if (visible) swipe.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  return (
    <Modal visible={visible} transparent animationType="slide" statusBarTranslucent navigationBarTranslucent onRequestClose={close}>
      {/* a Modal is its own window on Android: gestures need their own root in it */}
      <GestureHandlerRootView style={{ flex: 1 }}>
      <Pressable style={styles.backdrop} onPress={close} accessibilityLabel="Close">
        <GestureDetector gesture={swipe.gesture}>
        <Animated.View style={swipe.style}>
        <Pressable style={[styles.sheet, keyboard ? { marginBottom: keyboard, paddingBottom: 12, maxHeight: screen - keyboard - insets.top - 12 } : { paddingBottom: insets.bottom + 12 }]} onPress={() => {}}>
          <View style={styles.handle} />
          <View style={styles.titleRow}>
            <Text style={[styles.title, multi && { flex: 1, textAlign: 'left' }]}>{title}</Text>
            {multi && (
              <Pressable onPress={close} style={styles.done} accessibilityRole="button">
                <Text style={styles.doneText}>{added.size ? `Done · ${added.size} added` : 'Done'}</Text>
              </Pressable>
            )}
          </View>
          <View style={styles.tabs}>
            {(['search', 'playlists', 'liked'] as Tab[]).map((k) => (
              <Pressable key={k} onPress={() => {
                  if (k === 'liked') Keyboard.dismiss(); // no search box there: the keyboard goes, properly
                  setError('');
                  setTab(k);
                }} style={[styles.tab, tab === k && styles.tabOn]} accessibilityRole="tab">
                <Text style={[styles.tabText, tab === k && styles.tabTextOn]} numberOfLines={1}>{TAB_LABEL[k]}</Text>
              </Pressable>
            ))}
          </View>
          {tab === 'search' && (
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Song, artist, or a Spotify link"
              placeholderTextColor={colors.muted}
              style={styles.input}
              autoFocus
              autoCapitalize="none"
              returnKeyType="search"
              {...inputColors}
            />
          )}
          {busy || (tab === 'liked' && liked === null) ? <ActivityIndicator color={colors.text} style={{ marginVertical: 16 }} /> : null}
          {!!error && <Text style={styles.empty}>{error}</Text>}
          {!busy && !error && tab === 'search' && query.trim() && !results.length ? <Text style={styles.empty}>Nothing found. Try another spelling?</Text> : null}
          {tab === 'liked' && liked?.length === 0 ? <Text style={styles.empty}>No Liked Songs (or Spotify needs connecting again in Settings → Music).</Text> : null}
          {tab === 'playlists' && !opened && (
            <TextInput
              value={plQuery}
              onChangeText={setPlQuery}
              placeholder="80s pop, türkçe rock, lo-fi…"
              placeholderTextColor={colors.muted}
              style={styles.input}
              autoFocus
              autoCapitalize="none"
              returnKeyType="search"
              {...inputColors}
            />
          )}
          {tab === 'playlists' && !opened && !busy && !error && plQuery.trim() && !playlists.length ? <Text style={styles.empty}>No playlists found. Try other words?</Text> : null}
          {tab === 'playlists' && !opened && (
            <FlatList
              simultaneousWith={swipe.gesture}
              data={playlists}
              keyExtractor={(p) => String(p.id)}
              keyboardShouldPersistTaps="handled"
              style={styles.list}
              onScroll={swipe.onScroll}
              scrollEventThrottle={32}
              renderItem={({ item }) => (
                <Pressable onPress={() => openPlaylist(item)} style={({ pressed }) => [styles.row, pressed && styles.rowPressed]} accessibilityRole="button" accessibilityLabel={`Open ${item.title}, ${item.songs} songs`}>
                  {item.cover ? <Image source={{ uri: item.cover }} style={styles.cover} /> : <View style={[styles.cover, styles.noCover]} />}
                  <View style={{ flex: 1 }}>
                    <Text style={styles.name} numberOfLines={1}>{item.title}</Text>
                    <Text style={styles.artist} numberOfLines={1}>{`${item.songs} songs${item.by ? ` · ${item.by}` : ''}`}</Text>
                  </View>
                  <Ionicons name="chevron-forward" size={20} color={colors.muted} />
                </Pressable>
              )}
            />
          )}
          {tab === 'playlists' && opened && (
            <>
              <View style={styles.plHead}>
                <Pressable onPress={() => { setOpened(null); setPlSongs(null); setNote(''); }} hitSlop={10} accessibilityLabel="Back to the playlists">
                  <Ionicons name="chevron-back" size={24} color={colors.text} />
                </Pressable>
                <Text style={styles.plTitle} numberOfLines={1}>{opened.title}</Text>
                {multi && plSongs && plSongs.length > 0 && (
                  <Pressable onPress={addAll} style={[styles.done, addingAll && { opacity: 0.6 }]} disabled={addingAll} accessibilityRole="button">
                    <Text style={styles.doneText}>{addingAll ? 'Adding…' : `Add all ${plSongs.length}`}</Text>
                  </Pressable>
                )}
              </View>
              {!!note && <Text style={styles.note}>{note}</Text>}
              {plSongs === null && <ActivityIndicator color={colors.text} style={{ marginVertical: 16 }} />}
              <FlatList
                simultaneousWith={swipe.gesture}
                data={plSongs ?? []}
                keyExtractor={(t) => String(t.id)}
                style={styles.list}
                onScroll={swipe.onScroll}
                scrollEventThrottle={32}
                renderItem={({ item }) => {
                  const st = dzState.get(item.id);
                  const key = `dz${item.id}`;
                  return (
                    <Pressable onPress={() => pickDz(item)} style={({ pressed }) => [styles.row, pressed && styles.rowPressed]} accessibilityRole="button" accessibilityLabel={`Add ${item.title} by ${item.artist}`}>
                      <Pressable onPress={() => pv.toggleFind(key, async () => item.preview)} hitSlop={4} accessibilityLabel={`${pv.is(key) ? 'Stop' : 'Play'} a preview of ${item.title}`}>
                        {item.album?.cover ? <Image source={{ uri: item.album.cover }} style={styles.cover} /> : <View style={[styles.cover, styles.noCover]} />}
                        <View style={[styles.coverPlay, pv.is(key) && { backgroundColor: 'rgba(0,0,0,0.55)' }]}>
                          <Ionicons name={pv.is(key) ? 'pause' : pv.noPreview(key) ? 'volume-mute' : 'play'} size={16} color={colors.text} />
                        </View>
                      </Pressable>
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.name, pv.is(key) && { color: '#5BE0A0' }, st === 'missing' && { color: colors.muted }]} numberOfLines={1}>{item.title}</Text>
                        <Text style={styles.artist} numberOfLines={1}>{st === 'missing' ? 'Not on Spotify' : item.artist}</Text>
                        {pv.is(key) && (
                          <View style={styles.bar}>
                            <View style={[styles.barFill, { width: `${pv.progress * 100}%` }]} />
                          </View>
                        )}
                      </View>
                      {st === 'finding' ? (
                        <ActivityIndicator size="small" color={colors.text} />
                      ) : (
                        <Ionicons name={st === 'added' ? 'checkmark-circle' : st === 'missing' ? 'close-circle-outline' : 'add-circle-outline'} size={26} color={st === 'added' ? '#5BE0A0' : st === 'missing' ? colors.muted : colors.text} />
                      )}
                    </Pressable>
                  );
                }}
              />
            </>
          )}
          {tab !== 'playlists' && (
          <FlatList
            simultaneousWith={swipe.gesture}
            data={list}
            keyExtractor={(t) => t.id}
            keyboardShouldPersistTaps="handled"
            style={styles.list}
            onScroll={swipe.onScroll}
            scrollEventThrottle={32}
            renderItem={({ item }) => (
              <Pressable onPress={() => pick(item)} style={({ pressed }) => [styles.row, pressed && styles.rowPressed]} accessibilityRole="button" accessibilityLabel={`${isIn(item) ? 'Added' : 'Add'} ${item.name} by ${item.artist}`}>
                {/* the cover plays a preview; the rest of the row adds the song */}
                <Pressable
                  onPress={() => pv.toggleFind(item.id, async () => previewOf(item.artist, cleanTitle(item.name), await isrcOf(item.id)))}
                  hitSlop={4}
                  accessibilityLabel={`${pv.is(item.id) ? 'Stop' : 'Play'} a preview of ${item.name}`}
                >
                  {item.image ? <Image source={{ uri: item.image }} style={styles.cover} /> : <View style={[styles.cover, styles.noCover]} />}
                  <View style={[styles.coverPlay, pv.is(item.id) && { backgroundColor: 'rgba(0,0,0,0.55)' }]}>
                    {pv.finding(item.id) ? (
                      <ActivityIndicator size="small" color={colors.text} />
                    ) : (
                      <Ionicons name={pv.is(item.id) ? 'pause' : pv.noPreview(item.id) ? 'volume-mute' : 'play'} size={16} color={colors.text} />
                    )}
                  </View>
                </Pressable>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.name, pv.is(item.id) && { color: '#5BE0A0' }]} numberOfLines={1}>{item.name}</Text>
                  <Text style={styles.artist} numberOfLines={1}>{item.artist}</Text>
                  {pv.is(item.id) && (
                    <View style={styles.bar}>
                      <View style={[styles.barFill, { width: `${pv.progress * 100}%` }]} />
                    </View>
                  )}
                </View>
                <Ionicons name={isIn(item) ? 'checkmark-circle' : 'add-circle-outline'} size={26} color={isIn(item) ? '#5BE0A0' : colors.text} />
              </Pressable>
            )}
          />
          )}
        </Pressable>
        </Animated.View>
        </GestureDetector>
      </Pressable>
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-end' },
  sheet: { maxHeight: '85%', backgroundColor: colors.surface, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, paddingHorizontal: 16, paddingTop: 10 },
  handle: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: colors.line, marginBottom: 10 },
  plHead: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 8 },
  plTitle: { flex: 1, fontFamily: fonts.sansBold, fontSize: 16, color: colors.text },
  note: { fontFamily: fonts.sansRegular, fontSize: 13, lineHeight: 18, color: colors.muted, marginBottom: 8 },
  title: { fontFamily: fonts.sansBold, fontSize: 18, color: colors.text, textAlign: 'center' },
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, marginBottom: 12 },
  done: { paddingHorizontal: 16, paddingVertical: 8, borderRadius: radius.pill, backgroundColor: colors.accent },
  doneText: { fontFamily: fonts.sansBold, fontSize: 14, color: colors.accentText },
  coverPlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.3)' },
  bar: { height: 2, borderRadius: 1, backgroundColor: 'rgba(255,255,255,0.15)', marginTop: 5, overflow: 'hidden' },
  barFill: { height: 2, backgroundColor: '#5BE0A0' },
  tabs: { flexDirection: 'row', gap: 8, marginBottom: 12 },
  tab: { flex: 1, paddingVertical: 10, borderRadius: radius.pill, alignItems: 'center', ...frost },
  tabOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  tabText: { fontFamily: fonts.sans, fontSize: 14, color: colors.text },
  tabTextOn: { color: colors.accentText },
  input: { ...glassField, borderRadius: radius.pill, paddingHorizontal: 18, paddingVertical: 12, color: colors.text, fontFamily: fonts.sansRegular, fontSize: 15, marginBottom: 6 },
  empty: { fontFamily: fonts.sansRegular, fontSize: 14, color: colors.muted, textAlign: 'center', marginVertical: 14, paddingHorizontal: 12 },
  list: { flexGrow: 0 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 9, paddingHorizontal: 6, borderRadius: radius.sm },
  rowPressed: { backgroundColor: colors.raised },
  cover: { width: 46, height: 46, borderRadius: 8 },
  noCover: { backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' },
  name: { fontFamily: fonts.sans, fontSize: 15, color: colors.text },
  artist: { fontFamily: fonts.sansRegular, fontSize: 13, color: colors.muted, marginTop: 2 },
});
