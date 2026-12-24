import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState } from 'react';
import { addMyVideo, inMyVideos, removeMyVideo } from '../../lib/myVideos';
import { youTubeId } from '../../lib/videoDock';
import { Pill } from './Pill';

/** ⭐ on a video: keep it in My YouTube (or take it out again). */
export function MyYouTubeButton({ url }: { url: string }) {
  const db = useSQLiteContext();
  const id = youTubeId(url);
  const [kept, setKept] = useState(false);
  useEffect(() => {
    if (id) inMyVideos(db, id).then(setKept).catch(() => {});
  }, [db, id]);
  if (!id) return null;
  const toggle = async () => {
    if (kept) await removeMyVideo(db, id);
    else await addMyVideo(db, url).catch(() => {});
    setKept(!kept);
  };
  return <Pill label={kept ? 'In My YouTube' : 'My YouTube'} icon={kept ? 'star' : 'star-outline'} variant={kept ? 'on' : 'plain'} onPress={toggle} />;
}
