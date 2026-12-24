import { router, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useState } from 'react';
import { FlatList, Image, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BAR_SPACE, FloatingBar, useScrolled } from '../components/FloatingBar';
import { BlurSource, useBlurSource } from '../components/Glass';
import { PressScale } from '../components/motion';
import { ShowWash } from '../components/radioParts';
import { IconButton, PillButton, StatusLine, type Status } from '../components/ui';
import { showAlert } from '../lib/dialog';
import { addMyVideo, fillMissingTitles, listMyVideos, removeMyVideo, shuffled, thumbOf, type MyVideo } from '../lib/myVideos';
import { colors, fonts, glassField, inputColors, radius } from '../lib/theme';
import { playVideos } from '../lib/videoDock';

/**
 * My YouTube: the videos you picked yourself, newest first. Share a video from the YouTube app to Lifelog (or
 * paste its link) to add it; tap one to play from there on; ▶ plays them all, 🔀 in a random order. Hold one to
 * take it out.
 */
export default function MyYouTube() {
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const blur = useBlurSource();
  const { scrolled, onScroll } = useScrolled();
  const params = useLocalSearchParams<{ add?: string }>();
  const [videos, setVideos] = useState<MyVideo[]>([]);
  const [link, setLink] = useState('');
  const [status, setStatus] = useState<Status>({ kind: 'idle' });

  const load = useCallback(() => listMyVideos(db).then(setVideos).catch(() => {}), [db]);
  useEffect(() => {
    load();
    fillMissingTitles(db).then((n) => { if (n) load(); }).catch(() => {});
  }, [db, load]);

  const add = useCallback(
    async (text: string) => {
      setStatus({ kind: 'busy' });
      try {
        const v = await addMyVideo(db, text);
        setLink('');
        setStatus({ kind: 'ok', msg: `Added${v.title ? `: ${v.title}` : ''}` });
        load();
      } catch (e) {
        setStatus({ kind: 'err', msg: e instanceof Error ? e.message : String(e) });
      }
    },
    [db, load],
  );
  // shared from the YouTube app (root layout's share handler sends it here)
  useEffect(() => {
    if (!params.add) return;
    add(params.add);
    router.setParams({ add: undefined });
  }, [params.add, add]);

  const ids = videos.map((v) => v.video_id);
  const remove = (v: MyVideo) =>
    showAlert('Take it out?', v.title ?? 'This video', [
      { text: 'Keep', style: 'cancel' },
      { text: 'Take out', style: 'destructive', onPress: () => removeMyVideo(db, v.video_id).then(load) },
    ]);

  return (
    <View style={styles.screen}>
      <ShowWash />
      <BlurSource target={blur}>
        <FlatList
          data={videos}
          keyExtractor={(v) => v.video_id}
          onScroll={onScroll}
          scrollEventThrottle={32}
          contentContainerStyle={[styles.content, { paddingTop: insets.top + BAR_SPACE, paddingBottom: insets.bottom + 140 }]}
          ListHeaderComponent={
            <View style={styles.head}>
              <View style={styles.addRow}>
                <TextInput
                  style={styles.input}
                  placeholder="Paste a YouTube link"
                  placeholderTextColor={colors.muted}
                  value={link}
                  onChangeText={setLink}
                  onSubmitEditing={() => link.trim() && add(link)}
                  autoCapitalize="none"
                  autoCorrect={false}
                  {...inputColors}
                />
                <PillButton label="Add" onPress={() => link.trim() && add(link)} disabled={!link.trim() || status.kind === 'busy'} />
              </View>
              <StatusLine status={status} />
              {videos.length > 0 && (
                <View style={styles.playRow}>
                  <PillButton label={`▶ Play all · ${videos.length}`} onPress={() => playVideos(ids, 0, 'My YouTube')} />
                  <PillButton label="🔀 Shuffle" ghost onPress={() => playVideos(shuffled(ids), 0, 'My YouTube · shuffled')} />
                </View>
              )}
            </View>
          }
          ListEmptyComponent={
            <Text style={styles.empty}>
              Nothing here yet. In the YouTube app, tap Share on a video and pick Lifelog, or paste a link above. Songs, beautiful clips,
              anything you want to keep.
            </Text>
          }
          renderItem={({ item, index }) => (
            <PressScale style={styles.row} onPress={() => playVideos(ids, index, 'My YouTube')} onLongPress={() => remove(item)} accessibilityLabel={item.title ?? 'A video'}>
              <Image source={{ uri: thumbOf(item.video_id) }} style={styles.thumb} resizeMode="cover" />
              <View style={styles.text}>
                <Text style={styles.title} numberOfLines={2}>
                  {item.title ?? 'A video'}
                </Text>
                {!!item.author && (
                  <Text style={styles.author} numberOfLines={1}>
                    {item.author}
                  </Text>
                )}
              </View>
            </PressScale>
          )}
        />
      </BlurSource>
      <FloatingBar blur={blur} scrolled={scrolled}>
        <IconButton icon="arrow-back" label="Back" onPress={() => router.back()} />
        <Text style={styles.barTitle}>My YouTube</Text>
        <View style={{ width: 44 }} />
      </FloatingBar>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { paddingHorizontal: 16, gap: 12, maxWidth: 900, width: '100%', alignSelf: 'center' },
  barTitle: { fontFamily: fonts.sans, fontSize: 17, color: colors.text },
  head: { gap: 10, marginBottom: 4 },
  addRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  input: { flex: 1, ...glassField, borderRadius: radius.pill, paddingHorizontal: 16, paddingVertical: 12, fontFamily: fonts.sansRegular, fontSize: 15, color: colors.text },
  playRow: { flexDirection: 'row', gap: 10 },
  empty: { fontFamily: fonts.sansRegular, fontSize: 14, lineHeight: 21, color: colors.muted, marginTop: 20 },
  row: { flexDirection: 'row', gap: 12, alignItems: 'center' },
  thumb: { width: 148, aspectRatio: 16 / 9, borderRadius: 10, backgroundColor: colors.raised },
  text: { flex: 1, gap: 4 },
  title: { fontFamily: fonts.sans, fontSize: 15, lineHeight: 20, color: colors.text },
  author: { fontFamily: fonts.sansRegular, fontSize: 13, color: colors.muted },
});
