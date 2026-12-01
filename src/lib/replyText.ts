import { jsonrepair } from 'jsonrepair';

/*
 * Messages out of an AI's JSON reply, however it wrapped them. Asked for {"messages":["…","…"]}, Gemini once sent
 * the whole list as ONE message, still wrapped in a chat-format layer:
 *   [{"role":"user","content":"{\"messages\":[\"RF arızası…\",\"Hâlâ 4'te…\"]}"}]
 * and that raw text landed in the Check-in chat. Pure, so it's tested.
 */

const looksLikeJson = (s: string) => /^\s*[[{]/.test(s) && /[\]}]\s*$/.test(s);

function parse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    try {
      return JSON.parse(jsonrepair(s));
    } catch {
      return undefined;
    }
  }
}

/** Every message in `x`: strings as they are, JSON-looking strings opened up, {messages}/{content}/{text} followed. */
export function unwrapMessages(x: unknown, depth = 0): string[] {
  if (depth > 6 || x == null) return [];
  if (typeof x === 'string') {
    const t = x.trim();
    if (!t) return [];
    if (looksLikeJson(t)) {
      const inner = parse(t);
      if (inner !== undefined) {
        const got = unwrapMessages(inner, depth + 1);
        if (got.length) return got;
      }
    }
    return [t];
  }
  if (Array.isArray(x)) return x.flatMap((v) => unwrapMessages(v, depth + 1));
  if (typeof x === 'object') {
    const o = x as Record<string, unknown>;
    for (const k of ['messages', 'content', 'text', 'message', 'body']) if (k in o) return unwrapMessages(o[k], depth + 1);
  }
  return [];
}

/** A saved message that is really a wrapped list (the case above): its messages, one paragraph each. Else null. */
export function repairWrapped(content: string): string | null {
  if (!looksLikeJson(content)) return null;
  const got = unwrapMessages(content);
  return got.length && !(got.length === 1 && got[0] === content.trim()) ? got.join('\n\n') : null;
}
