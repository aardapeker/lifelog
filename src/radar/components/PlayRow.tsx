import { useSQLiteContext } from 'expo-sqlite';
import { useState } from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';
import { playChannel, playVideos } from '../../lib/videoDock';
import { channelId } from '../local/sources/youtube';
import { getJson, setJson } from '../local/store';
import type { FeedItem, Topic } from '../types';
import { fonts } from '../theme';
import { colors as app } from '../../lib/theme';
import { Pill } from './Pill';
import { videoId } from './VideoPlayer';

/**
 * Over a topic's feed when it follows YouTube channels: ▶ the topic's new videos one after another, or ▶ a
 * whole channel (all its uploads, newest first). They play in the player that shrinks to the corner.
 */
export function PlayRow({ topic, items }: { topic: Topic; items: FeedItem[] }) {
  const db = useSQLiteContext();
  const [problem, setProblem] = useState('');
  const channels = topic.sources.youtubeChannels ?? [];
  const videos = items.filter((i) => i.type === 'VIDEO').map((i) => videoId(i.url)).filter((id): id is string => !!id);
  if (!channels.length && !videos.length) return null;

  const channel = async (ref: string) => {
    setProblem('');
    try {
      const cache = await getJson<Record<string, string>>(db, 'radar.cache', {});
      const id = await channelId(ref, cache);
      await setJson(db, 'radar.cache', cache); // a handle looked up once is known from now on
      if (!id) throw new Error(`Couldn't find the YouTube channel ${ref}.`);
      playChannel(id, ref.replace(/^@/, ''));
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
        {videos.length > 0 && <Pill label={`Play all · ${videos.length}`} icon="play" variant="solid" onPress={() => playVideos(videos, 0, topic.name)} />}
        {channels.map((ref) => (
          <Pill key={ref} label={ref.replace(/^@/, '')} icon="play-circle-outline" onPress={() => channel(ref)} />
        ))}
      </ScrollView>
      {!!problem && <Text style={styles.problem}>{problem}</Text>}
    </>
  );
}

const styles = StyleSheet.create({
  row: { gap: 8, paddingHorizontal: 16, paddingBottom: 8 },
  problem: { fontFamily: fonts.sansRegular, fontSize: 13, color: app.danger, paddingHorizontal: 16, paddingBottom: 6 },
});
