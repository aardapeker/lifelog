import * as Sharing from 'expo-sharing';
import { router, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BAR_SPACE, FloatingBar, useScrolled } from '../../components/FloatingBar';
import { BlurSource, useBlurSource } from '../../components/Glass';
import { PhotoViewer } from '../../components/PhotoViewer';
import { ComicPlayer } from '../../components/ComicPlayer';
import { ShowWash } from '../../components/radioParts';
import { IconButton, PillButton } from '../../components/ui';
import { canMakeVideo, comicUri, comicVideo, deleteComic, getComic, type Comic } from '../../lib/comics';
import { showAlert } from '../../lib/dialog';
import { formatDate } from '../../lib/notes';
import { colors, fonts } from '../../lib/theme';

/** One comic page: tap it to zoom, share it, or go to the entry it came from. */
export default function ComicScreen() {
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const blur = useBlurSource();
  const { scrolled, onScroll } = useScrolled();
  const { id } = useLocalSearchParams<{ id: string }>();
  const [comic, setComic] = useState<Comic | null>(null);
  const [zoom, setZoom] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [making, setMaking] = useState('');
  const [problem, setProblem] = useState('');
  const video = async () => {
    if (!comic || making) return;
    setProblem('');
    setMaking('…');
    try {
      const uri = await comicVideo(db, comic, setMaking);
      setMaking('');
      await Sharing.shareAsync(uri, { mimeType: 'video/mp4', dialogTitle: comic.title }).catch(() => {});
    } catch (e) {
      setMaking('');
      setProblem(e instanceof Error ? e.message : String(e));
    }
  };
  useEffect(() => {
    getComic(db, Number(id)).then(setComic).catch(() => {});
  }, [db, id]);

  const share = () => comic && Sharing.shareAsync(comicUri(comic.file), { mimeType: comic.file.endsWith('.jpg') ? 'image/jpeg' : 'image/png', dialogTitle: comic.title }).catch(() => {});
  const remove = () =>
    showAlert('Delete this comic?', 'It is kept for good otherwise.', [
      { text: 'Keep', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          if (comic) await deleteComic(db, comic.id);
          router.back();
        },
      },
    ]);

  return (
    <View style={styles.screen}>
      <ShowWash />
      <BlurSource target={blur}>
        <ScrollView contentContainerStyle={[styles.content, { paddingTop: insets.top + BAR_SPACE, paddingBottom: insets.bottom + 40 }]} onScroll={onScroll} scrollEventThrottle={32}>
          {comic && (
            <>
              <Text style={styles.title}>{comic.title}</Text>
              <Text style={styles.when}>{formatDate(comic.at).split(',').slice(0, 2).join(',')}</Text>
              <Pressable onPress={() => setZoom(true)} accessibilityLabel="Zoom in">
                <Image source={{ uri: comicUri(comic.file) }} style={styles.page} resizeMode="contain" />
              </Pressable>
              <View style={styles.buttons}>
                <PillButton label="▶ Play" onPress={() => setPlaying(true)} />
                <PillButton label="Share" ghost onPress={share} />
                {canMakeVideo() && <PillButton label={making || '🎬 Video'} ghost onPress={video} disabled={!!making} />}
                {comic.note_id !== null && <PillButton label="The entry" ghost onPress={() => router.push(`/entry/${comic.note_id}`)} />}
              </View>
              {!!problem && <Text style={styles.problem}>{problem}</Text>}
            </>
          )}
        </ScrollView>
      </BlurSource>
      <FloatingBar blur={blur} scrolled={scrolled}>
        <IconButton icon="arrow-back" label="Back" onPress={() => router.back()} />
        <Text style={styles.barTitle}>Comic</Text>
        <IconButton icon="trash-outline" label="Delete this comic" onPress={remove} />
      </FloatingBar>
      {comic && <PhotoViewer uris={[comicUri(comic.file)]} start={zoom ? 0 : null} onClose={() => setZoom(false)} />}
      {comic && <ComicPlayer comic={comic} open={playing} onClose={() => setPlaying(false)} />}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { paddingHorizontal: 16, gap: 6, maxWidth: 760, width: '100%', alignSelf: 'center' },
  barTitle: { fontFamily: fonts.sans, fontSize: 17, color: colors.text },
  title: { fontFamily: fonts.display, fontSize: 28, color: colors.text },
  when: { fontFamily: fonts.sansRegular, fontSize: 13, color: colors.muted, marginBottom: 10 },
  page: { width: '100%', aspectRatio: 3 / 4, borderRadius: 10, backgroundColor: colors.raised },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 14 },
  problem: { fontFamily: fonts.sansRegular, fontSize: 13, color: colors.danger, marginTop: 8 },
});
