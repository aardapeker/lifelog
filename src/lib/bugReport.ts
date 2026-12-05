import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import { Dimensions } from 'react-native';
import { bugTitle, richText } from './notionText';

/*
 * Bug reports from inside Lifelog, to Arda's own Notion: a "🐞 Lifelog bugs" database that Claude reads on a
 * schedule (Mon, Wed, Fri), fixes what it can, and asks before pushing. The report is what you type, a screenshot
 * of the screen you were on, and the page, version and device. It goes only to your Notion (a private
 * integration token in Settings → Privacy), never to the public repo. The database is found by its name, so no
 * id of your workspace sits in the code.
 */

const TOKEN = 'notion.bugToken';
const SOURCE = 'notion.bugSource'; // the database's data source id, found once
const API = 'https://api.notion.com/v1';
const VERSION = '2025-09-03';
export const BUG_DATABASE = 'Lifelog bugs';

export const getBugToken = () => SecureStore.getItemAsync(TOKEN);
export async function setBugToken(v: string): Promise<void> {
  const t = v.trim();
  await SecureStore.deleteItemAsync(SOURCE); // another token can see another workspace
  if (t) await SecureStore.setItemAsync(TOKEN, t);
  else await SecureStore.deleteItemAsync(TOKEN);
}

export const appBuild = () => `${Constants.expoConfig?.version ?? '?'} (${Constants.nativeBuildVersion ?? Constants.expoConfig?.android?.versionCode ?? '?'})`;

/** A tablet has a short side of 600 dp or more. */
export const deviceKind = (): 'Phone' | 'Tablet' => {
  const { width, height } = Dimensions.get('window');
  return Math.min(width, height) >= 600 ? 'Tablet' : 'Phone';
};

/** What a report holds. */
export type Bug = { title: string; text: string; page: string; screenshot?: string | null };

class NotionError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(token: string, path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  const res = await fetch(`${API}${path}`, {
    ...rest,
    headers: {
      Authorization: `Bearer ${token}`,
      'Notion-Version': VERSION,
      ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(rest.headers ?? {}),
    },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  if (!res.ok) {
    const why = await res
      .json()
      .then((b: { message?: string }) => b.message ?? '')
      .catch(() => '');
    const hint = res.status === 401 ? ' Check the token.' : res.status === 404 ? ` Share "${BUG_DATABASE}" with the integration (⋯ → Connections).` : '';
    throw new NotionError(res.status, `Notion answered ${res.status}${why ? `: ${why}` : ''}.${hint}`);
  }
  return (await res.json()) as T;
}

/** The bugs database the token can see (only pages shared with the integration show up). */
async function source(token: string): Promise<string> {
  const known = await SecureStore.getItemAsync(SOURCE);
  if (known) return known;
  const found = await call<{ results: { id: string; title?: { plain_text: string }[] }[] }>(token, '/search', {
    method: 'POST',
    json: { query: BUG_DATABASE, filter: { property: 'object', value: 'data_source' } },
  });
  const hit = found.results.find((r) => (r.title ?? []).map((t) => t.plain_text).join('').includes(BUG_DATABASE));
  if (!hit) throw new Error(`Can't see the "${BUG_DATABASE}" database. In Notion, open it, ⋯ → Connections, and add your integration.`);
  await SecureStore.setItemAsync(SOURCE, hit.id);
  return hit.id;
}

/** Uploads the screenshot to Notion (it must be attached within the hour, which it is, right after). */
async function upload(token: string, uri: string): Promise<string> {
  const { id } = await call<{ id: string }>(token, '/file_uploads', { method: 'POST', json: {} });
  const form = new FormData();
  // React Native's fetch sends a local file given as { uri, name, type }
  form.append('file', { uri, name: 'screenshot.jpg', type: 'image/jpeg' } as unknown as Blob);
  await call(token, `/file_uploads/${id}/send`, { method: 'POST', body: form });
  return id;
}

/** Files the bug in Notion. Returns its page's link. */
export async function sendBug(bug: Bug, token?: string | null): Promise<string> {
  const t = token ?? (await getBugToken());
  if (!t) throw new Error('No Notion token yet (Settings → Privacy → Bug reports).');
  let ds = await source(t);
  // the screenshot is a nice extra: a report still goes out without it
  let shot: string | null = null;
  let shotNote = '';
  if (bug.screenshot) {
    try {
      shot = await upload(t, bug.screenshot);
    } catch (e) {
      shotNote = `\n\n(The screenshot couldn't be uploaded: ${e instanceof Error ? e.message : String(e)})`;
    }
  }
  const create = () =>
    call<{ url: string }>(t, '/pages', {
      method: 'POST',
      json: {
        parent: { type: 'data_source_id', data_source_id: ds },
        properties: {
          Bug: { title: richText(bugTitle(bug.title, bug.text)) },
          'What happened': { rich_text: richText(bug.text.trim() + shotNote) },
          Page: { rich_text: richText(bug.page) },
          Version: { rich_text: richText(appBuild()) },
          Device: { select: { name: deviceKind() } },
          ...(shot ? { Screenshot: { files: [{ type: 'file_upload', file_upload: { id: shot }, name: 'screenshot.jpg' }] } } : {}),
        },
      },
    });
  try {
    return (await create()).url;
  } catch (e) {
    // the database was deleted or unshared since: look it up again, once
    if (e instanceof NotionError && e.status === 404) {
      await SecureStore.deleteItemAsync(SOURCE);
      ds = await source(t);
      return (await create()).url;
    }
    throw e;
  }
}
