/* Text for Notion's API. Pure (no React Native), so it's tested. */

/** The page's title for Notion: what you typed first, kept short. */
export function bugTitle(title: string, text: string): string {
  const t = (title.trim() || text.trim().split('\n')[0] || 'Bug').replace(/\s+/g, ' ');
  return t.length > 90 ? `${t.slice(0, 89)}…` : t;
}

/** Notion keeps at most 2,000 characters per text piece: long text goes in as several. */
export function richText(s: string) {
  const parts: { type: 'text'; text: { content: string } }[] = [];
  for (let i = 0; i < s.length && parts.length < 100; i += 2000) parts.push({ type: 'text', text: { content: s.slice(i, i + 2000) } });
  return parts;
}
