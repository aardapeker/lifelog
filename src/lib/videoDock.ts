import { useSyncExternalStore } from 'react';

/*
 * The video player that stays with you, YouTube-style: it opens big, shrinks to a small window in the corner
 * when you go back (and keeps playing while you look around), and opens big again with a tap. One player for
 * the whole app (components/VideoDock), so it never reloads when it changes size. What it plays: some videos
 * in order (a topic's new videos, or just one), or a whole channel (its uploads playlist).
 */

export type VideoQueue = { kind: 'videos'; ids: string[]; start: number } | { kind: 'channel'; channelId: string };
export type Dock = { queue: VideoQueue; title: string; big: boolean; key: number } | null;

let dock: Dock = null;
const listeners = new Set<() => void>();
const set = (d: Dock) => {
  dock = d;
  listeners.forEach((l) => l());
};
export const useVideoDock = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => dock,
  );

let key = 0;
/** Plays these videos in order, from `start`. */
export function playVideos(ids: string[], start = 0, title = 'Videos') {
  if (!ids.length) return;
  set({ queue: { kind: 'videos', ids, start: Math.max(0, Math.min(start, ids.length - 1)) }, title, big: true, key: ++key });
}
/** Plays a channel's uploads, newest first. */
export function playChannel(channelId: string, title: string) {
  set({ queue: { kind: 'channel', channelId }, title, big: true, key: ++key });
}
export const shrinkVideo = () => dock && set({ ...dock, big: false });
export const growVideo = () => dock && set({ ...dock, big: true });
export const closeVideo = () => set(null);

/** A YouTube link (watch?v=, youtu.be/, /shorts/, /embed/, /live/) or a bare id → the video's id. */
export function youTubeId(text: string): string | null {
  const t = text.trim();
  if (/^[\w-]{11}$/.test(t)) return t;
  return t.match(/(?:[?&]v=|\/shorts\/|youtu\.be\/|\/embed\/|\/live\/)([\w-]{11})/)?.[1] ?? null;
}

/** A channel's uploads playlist: its id with "UC" turned into "UU". */
export const uploadsOf = (channelId: string) => (channelId.startsWith('UC') ? `UU${channelId.slice(2)}` : channelId);

/** The little page that runs YouTube's player (the embed refuses to play without a page origin, "Error 153"). */
export function playerPage(q: VideoQueue, origin: string): string {
  const load =
    q.kind === 'videos'
      ? `p.loadPlaylist(${JSON.stringify(q.ids.slice(0, 200))}, ${q.start});`
      : `p.loadPlaylist({ listType: 'playlist', list: ${JSON.stringify(uploadsOf(q.channelId))}, index: 0 });`;
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;height:100%;background:#000;overflow:hidden}#p{position:absolute;inset:0;width:100%;height:100%}</style></head>
<body><div id="p"></div>
<script>
var p;
function say(m){ try { window.ReactNativeWebView.postMessage(JSON.stringify(m)); } catch (e) {} }
function onYouTubeIframeAPIReady(){
  p = new YT.Player('p', {
    host: 'https://www.youtube-nocookie.com',
    playerVars: { autoplay: 1, playsinline: 1, rel: 0, modestbranding: 1, origin: ${JSON.stringify(origin)} },
    events: {
      onReady: function(){ ${load} },
      onStateChange: function(e){
        var d = (p.getVideoData && p.getVideoData()) || {};
        say({ state: e.data, title: d.title || '', author: d.author || '', index: p.getPlaylistIndex ? p.getPlaylistIndex() : 0, count: (p.getPlaylist && p.getPlaylist() || []).length });
      },
      onError: function(e){ say({ error: e.data }); }
    }
  });
}
</script>
<script src="https://www.youtube.com/iframe_api"></script>
</body></html>`;
}
