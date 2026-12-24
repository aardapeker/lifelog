import { router, useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useState } from 'react';
import { Image, ScrollView, StyleSheet, Text, View } from 'react-native';
import { comicUri, listComics, makeComicNow, type Comic } from '../lib/comics';
import { colors, fonts, frost, radius } from '../lib/theme';
import { PressScale } from './motion';
import { PillButton, SectionTitle, StatusLine, type Status } from './ui';

/** Life tab: the comic pages so far (they're kept for good), and one made on the spot. */
export function ComicsCard() {
  const db = useSQLiteContext();
  const [comics, setComics] = useState<Comic[]>([]);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const load = useCallback(() => {
    listComics(db).then(setComics).catch(() => {});
  }, [db]);
  useFocusEffect(load);
  const now = async () => {
    setStatus({ kind: 'busy' });
    try {
      const c = await makeComicNow(db);
      setStatus({ kind: 'idle' });
      load();
      router.push(`/comics/${c.id}`);
    } catch (e) {
      setStatus({ kind: 'err', msg: e instanceof Error ? e.message : String(e) });
    }
  };
  return (
    <View>
      <SectionTitle title="Comics" />
      <Text style={styles.hint}>Now and then, a funny moment from your journal becomes a comic book page. They stay here for good.</Text>
      {comics.length > 0 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
          {comics.map((c) => (
            <PressScale key={c.id} style={styles.cover} onPress={() => router.push(`/comics/${c.id}`)} accessibilityLabel={c.title}>
              <Image source={{ uri: comicUri(c.file) }} style={styles.thumb} resizeMode="cover" />
              <Text style={styles.name} numberOfLines={2}>
                {c.title}
              </Text>
            </PressScale>
          ))}
        </ScrollView>
      )}
      {/* while it draws, the button itself says so (a spinner and a line under it left a big hole in the page) */}
      <PillButton
        label={status.kind === 'busy' ? '✏️ Drawing… (about half a minute)' : comics.length ? '💥 Make one now' : '💥 Make the first one'}
        ghost
        onPress={now}
        disabled={status.kind === 'busy'}
        style={{ marginTop: 10, alignSelf: 'flex-start' }}
      />
      {status.kind === 'err' && <StatusLine status={status} />}
    </View>
  );
}

const styles = StyleSheet.create({
  hint: { fontFamily: fonts.sansRegular, fontSize: 13, lineHeight: 19, color: colors.muted, marginBottom: 10 },
  row: { gap: 10 },
  cover: { width: 140, ...frost, borderRadius: radius.md, padding: 8, gap: 6 },
  thumb: { width: '100%', aspectRatio: 3 / 4, borderRadius: 8, backgroundColor: colors.raised },
  name: { fontFamily: fonts.sans, fontSize: 14, color: colors.text },
});
