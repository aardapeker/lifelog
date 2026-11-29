import { LinearGradient } from 'expo-linear-gradient';
import { router, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState } from 'react';
import { Image, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '../components/Icon';
import { FadeIn, PressScale, stagger } from '../components/motion';
import { ColourWash, WASH_BASE } from '../components/radioParts';
import { IconButton } from '../components/ui';
import { albumColors } from '../lib/albumColors';
import { fillListeningWeek, listeningWeek, listeningWeeks, syncListens } from '../lib/listening';
import { weekLabel, weekStart, type Insight, type WeekStats } from '../lib/listenWeek';
import { colors, fonts, frost, radius } from '../lib/theme';

/*
 * Your listening, week by week: the minutes, the top song and artist, and insight cards (the song you had on
 * repeat, the decade you lived in, a streak, an odd pair of artists, someone new, the nights). Spotify's weekly
 * stats, from Lifelog's own history, in the radio's look: the page takes the top song's colours.
 */

const fmt = (n: number) => n.toLocaleString('en-US');
const WEEK = 7 * 86_400_000;

export default function ListeningScreen() {
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const { week } = useLocalSearchParams<{ week?: string }>();
  const thisWeek = weekStart(Date.now());
  const start = week ? weekStart(Number(week)) : thisWeek;
  const [w, setW] = useState<WeekStats | null>(null);
  const [past, setPast] = useState<Awaited<ReturnType<typeof listeningWeeks>>>([]);
  const [glow, setGlow] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const load = () => listeningWeek(db, start).then((x) => alive && setW(x));
    load();
    listeningWeeks(db).then((x) => alive && setPast(x));
    // this week: the newest plays first; then whatever's missing about the songs (lengths, covers, years, photos)
    (start === thisWeek ? syncListens(db).catch(() => 0) : Promise.resolve(0))
      .then(() => fillListeningWeek(db, start).catch(() => false))
      .then(() => alive && load())
      .then(() => listeningWeeks(db).then((x) => alive && setPast(x)));
    return () => {
      alive = false;
    };
  }, [db, start, thisWeek]);

  const cover = w?.songs[0]?.image ?? null;
  useEffect(() => {
    let alive = true;
    albumColors(cover).then((p) => alive && setGlow(p?.glow ?? null));
    return () => {
      alive = false;
    };
  }, [cover]);

  const go = (s: number) => router.setParams({ week: String(s) });
  const topSong = w?.songs[0];
  const topArtist = w?.artists[0];

  return (
    <View style={styles.screen}>
      <ColourWash glow={glow} />
      <View style={[styles.bar, { paddingTop: insets.top + 8 }]}>
        <IconButton icon="close" label="Close" onPress={() => (router.canGoBack() ? router.back() : router.replace('/radio'))} />
        <View style={styles.weekNav}>
          <IconButton icon="chevron-back-outline" label="The week before" size={36} onPress={() => go(start - WEEK)} />
          <Text style={styles.week}>{weekLabel(start)}</Text>
          <View style={{ opacity: start >= thisWeek ? 0.3 : 1 }} pointerEvents={start >= thisWeek ? 'none' : 'auto'}>
            <IconButton icon="chevron-forward-outline" label="The week after" size={36} onPress={() => go(start + WEEK)} />
          </View>
        </View>
        <View style={{ width: 44 }} />
      </View>

      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 40 }]}>
        {w && !w.plays ? (
          <Text style={styles.empty}>No plays this week yet. Lifelog saves your Spotify plays every few hours; play something and look again later.</Text>
        ) : null}

        {w && w.plays > 0 && (
          <FadeIn key={start}>
            {/* the numbers */}
            <View style={styles.hero}>
              <Text style={styles.heroLabel}>Minutes listened</Text>
              <Text style={styles.heroNumber}>{fmt(w.minutes)}</Text>
              <Text style={styles.heroSub}>
                {fmt(w.plays)} plays · {w.days} {w.days === 1 ? 'day' : 'days'}
              </Text>
            </View>

            <View style={styles.pair}>
              {topSong && (
                <View style={styles.tile}>
                  <Text style={styles.tileLabel}>Top song</Text>
                  <Text style={styles.tileName} numberOfLines={2}>
                    {topSong.name}
                  </Text>
                  <Text style={styles.tileSub} numberOfLines={1}>
                    {topSong.artist} · {topSong.plays} plays
                  </Text>
                  {topSong.image ? <Image source={{ uri: topSong.image }} style={styles.tileCover} /> : <View style={styles.tileCover} />}
                </View>
              )}
              {topArtist && (
                <View style={styles.tile}>
                  <Text style={styles.tileLabel}>Top artist</Text>
                  <Text style={styles.tileName} numberOfLines={2}>
                    {topArtist.name}
                  </Text>
                  <Change change={topArtist.change} />
                  {topArtist.image ? <Image source={{ uri: topArtist.image }} style={styles.tilePhoto} /> : <View style={styles.tilePhoto} />}
                </View>
              )}
            </View>

            {/* the insights, as cards to swipe through */}
            {w.insights.length > 0 && (
              <>
                <Text style={styles.section}>Insights</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.cards} style={styles.cardsRow}>
                  {w.insights.map((x, i) => (
                    <FadeIn key={`${x.kind}${i}`} delay={stagger(i, 70)}>
                      <InsightCard x={x} />
                    </FadeIn>
                  ))}
                </ScrollView>
              </>
            )}

            {/* the top five of each */}
            <View style={styles.lists}>
              <TopList title="Top songs" rows={w.songs.slice(0, 5).map((s) => ({ name: s.name, sub: s.artist, n: s.plays, image: s.image }))} />
              <TopList title="Top artists" round rows={w.artists.slice(0, 5).map((a) => ({ name: a.name, sub: `${a.plays} plays`, n: `${Math.round(a.minutes)} min`, image: a.image }))} />
            </View>
          </FadeIn>
        )}

        {/* every week with plays */}
        {past.filter((p) => p.start !== start).length > 0 && (
          <>
            <Text style={styles.section}>Past weeks</Text>
            <View style={styles.list}>
              {past
                .filter((p) => p.start !== start)
                .map((p, i) => (
                  <PressScale key={p.start} style={[styles.row, i > 0 && styles.divider]} scaleTo={0.98} onPress={() => go(p.start)} accessibilityLabel={weekLabel(p.start)}>
                    {p.top?.image ? <Image source={{ uri: p.top.image }} style={styles.thumb} /> : <View style={styles.thumb} />}
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={styles.rowTitle}>{weekLabel(p.start)}</Text>
                      <Text style={styles.rowSub} numberOfLines={1}>
                        {p.top ? `${p.top.name} · ${p.top.plays} plays` : `${p.plays} plays`}
                      </Text>
                    </View>
                    <Ionicons name="chevron-forward" size={18} color={colors.muted} />
                  </PressScale>
                ))}
            </View>
          </>
        )}
      </ScrollView>
    </View>
  );
}

/** ▲ 4 / ▼ 2 / New, next to the top artist (against last week). */
function Change({ change }: { change: number | null }) {
  if (change === 0) return null;
  const up = change === null || change > 0;
  return (
    <View style={[styles.change, { backgroundColor: up ? 'rgba(91, 224, 160, 0.16)' : 'rgba(255, 138, 128, 0.16)' }]}>
      <Text style={[styles.changeText, { color: up ? '#5BE0A0' : '#FF8A80' }]}>{change === null ? 'New' : `${up ? '▲' : '▼'} ${Math.abs(change)}`}</Text>
    </View>
  );
}

/** Each kind of insight: its colours, its picture(s), its words. */
const LOOK: Record<Insight['kind'], [string, string]> = {
  minutes: ['#D7385E', '#5A1027'],
  plays: ['#E9A23B', '#5B3A0C'],
  repeat: ['#F06A3D', '#5C1D0B'],
  decade: ['#5C8FD6', '#132A4D'],
  streak: ['#E04F6A', '#4A0F1E'],
  combo: ['#3FAE8F', '#0D3D31'],
  new: ['#9C6BE8', '#2E1556'],
  night: ['#3949AB', '#0C1033'],
};
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function InsightCard({ x }: { x: Insight }) {
  const words: { big: string; small: string; images: string[]; round?: boolean } = (() => {
    switch (x.kind) {
      case 'minutes':
        return { big: `${fmt(x.minutes)} minutes`, small: 'of music this week', images: x.images, round: true };
      case 'plays':
        return { big: `You hit ${x.song.plays} plays`, small: `${x.song.name}, ${x.song.artist}`, images: x.song.image ? [x.song.image] : [] };
      case 'repeat':
        return { big: `${x.times}× in one day`, small: `${x.song.name} on ${DAYS[new Date(x.at).getDay()]}. On repeat.`, images: x.song.image ? [x.song.image] : [] };
      case 'decade':
        return { big: `Deep in the ${x.decade}s`, small: `${fmt(x.minutes)} minutes of ${x.decade}s songs, by ${x.artists.join(' and ')}`, images: x.images };
      case 'streak':
        return { big: `${x.days} day streak`, small: `${x.artist.name}, every day in a row`, images: x.artist.image ? [x.artist.image] : [], round: true };
      case 'combo':
        return { big: 'Your unique combo', small: `${x.a.name} (${x.years[0]}) and ${x.b.name} (${x.years[1]}) in the same week`, images: [x.a.image, x.b.image].filter((i): i is string => !!i), round: true };
      case 'new':
        return { big: 'New in your rotation', small: `${x.artist.name}: ${x.artist.plays} plays, and never before this week`, images: x.artist.image ? [x.artist.image] : [], round: true };
      case 'night':
        return { big: `Night owl, ${x.share}%`, small: `of your plays after midnight${x.song ? `. Most of all: ${x.song.name}` : ''}`, images: x.song?.image ? [x.song.image] : [] };
    }
  })();
  const [a, b] = LOOK[x.kind];
  const many = words.images.length > 2;
  return (
    <LinearGradient colors={[a, b]} start={{ x: 0, y: 0 }} end={{ x: 0.6, y: 1 }} style={styles.card}>
      <View style={[styles.cardArt, many && styles.cardGrid]}>
        {words.images.slice(0, many ? 6 : 2).map((u, i) => (
          <Image
            key={u + i}
            source={{ uri: u }}
            style={[
              many ? styles.gridImg : words.images.length === 2 ? styles.pairImg : styles.oneImg,
              words.round && { borderRadius: 999 },
              !many && words.images.length === 2 && i === 1 && { marginLeft: -26 },
            ]}
          />
        ))}
      </View>
      <Text style={styles.cardBig}>{words.big}</Text>
      <Text style={styles.cardSmall} numberOfLines={3}>
        {words.small}
      </Text>
    </LinearGradient>
  );
}

function TopList({ title, rows, round }: { title: string; rows: { name: string; sub: string; n: number | string; image: string | null }[]; round?: boolean }) {
  return (
    <View style={styles.list}>
      <Text style={styles.listTitle}>{title}</Text>
      {rows.map((r, i) => (
        <View key={r.name + i} style={styles.topRow}>
          <Text style={styles.rank}>{i + 1}</Text>
          {r.image ? <Image source={{ uri: r.image }} style={[styles.small, round && { borderRadius: 999 }]} /> : <View style={[styles.small, round && { borderRadius: 999 }]} />}
          <View style={{ flex: 1 }}>
            <Text style={styles.rowTitle} numberOfLines={1}>
              {r.name}
            </Text>
            <Text style={styles.rowSub} numberOfLines={1}>
              {r.sub}
            </Text>
          </View>
          <Text style={styles.count}>{r.n}</Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: WASH_BASE },
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingBottom: 6 },
  weekNav: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  week: { fontFamily: fonts.sansBold, fontSize: 17, color: colors.text, minWidth: 130, textAlign: 'center' },
  content: { paddingHorizontal: 20 },
  empty: { fontFamily: fonts.sansRegular, fontSize: 15, lineHeight: 22, color: colors.muted, marginTop: 40, textAlign: 'center' },
  hero: { alignItems: 'center', marginTop: 18, marginBottom: 22 },
  heroLabel: { fontFamily: fonts.sans, fontSize: 14, color: 'rgba(255,255,255,0.75)' },
  heroNumber: { fontFamily: fonts.display, fontSize: 72, lineHeight: 80, letterSpacing: -2, color: colors.text, fontVariant: ['tabular-nums'] },
  heroSub: { fontFamily: fonts.sansRegular, fontSize: 14, color: 'rgba(255,255,255,0.7)' },
  pair: { flexDirection: 'row', gap: 12 },
  tile: { flex: 1, ...frost, borderRadius: radius.md, padding: 14, gap: 4 },
  tileLabel: { fontFamily: fonts.sansRegular, fontSize: 13, color: colors.muted },
  tileName: { fontFamily: fonts.display, fontSize: 19, lineHeight: 24, color: colors.text },
  tileSub: { fontFamily: fonts.sansRegular, fontSize: 12, color: colors.muted },
  tileCover: { width: '100%', aspectRatio: 1, borderRadius: 12, backgroundColor: colors.raised, marginTop: 8 },
  tilePhoto: { width: '100%', aspectRatio: 1, borderRadius: 999, backgroundColor: colors.raised, marginTop: 8 },
  change: { alignSelf: 'flex-start', borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2 },
  changeText: { fontFamily: fonts.sansBold, fontSize: 12 },
  section: { fontFamily: fonts.sansBold, fontSize: 19, color: colors.text, marginTop: 28, marginBottom: 12 },
  cardsRow: { marginHorizontal: -20 },
  cards: { paddingHorizontal: 20, gap: 12 },
  card: { width: 220, height: 300, borderRadius: 20, padding: 16, justifyContent: 'flex-end', overflow: 'hidden' },
  cardArt: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  cardGrid: { flexWrap: 'wrap', gap: 6, alignContent: 'center' },
  oneImg: { width: 130, height: 130, borderRadius: 14 },
  pairImg: { width: 96, height: 96, borderRadius: 14, borderWidth: 3, borderColor: 'rgba(0,0,0,0.25)' },
  gridImg: { width: 56, height: 56, borderRadius: 8 },
  cardBig: { fontFamily: fonts.display, fontSize: 26, lineHeight: 30, letterSpacing: -0.5, color: '#FFFFFF' },
  cardSmall: { fontFamily: fonts.sansRegular, fontSize: 13, lineHeight: 18, color: 'rgba(255,255,255,0.85)', marginTop: 6 },
  lists: { gap: 12, marginTop: 28 },
  list: { ...frost, borderRadius: radius.md, paddingHorizontal: 14, paddingVertical: 8 },
  listTitle: { fontFamily: fonts.sansBold, fontSize: 16, color: colors.text, paddingVertical: 8 },
  topRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 7 },
  rank: { fontFamily: fonts.display, fontSize: 17, color: colors.muted, width: 18, textAlign: 'center' },
  small: { width: 44, height: 44, borderRadius: 8, backgroundColor: colors.raised },
  count: { fontFamily: fonts.sans, fontSize: 13, color: colors.muted, fontVariant: ['tabular-nums'] },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: 'rgba(255,255,255,0.12)' },
  thumb: { width: 52, height: 52, borderRadius: 10, backgroundColor: colors.raised },
  rowTitle: { fontFamily: fonts.sans, fontSize: 15, color: colors.text },
  rowSub: { fontFamily: fonts.sansRegular, fontSize: 13, color: colors.muted },
});
