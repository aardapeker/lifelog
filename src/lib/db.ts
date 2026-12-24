import type { SQLiteDatabase } from 'expo-sqlite';

export const DB_NAME = 'lifelog.db';

// Each entry runs once, in order. Never edit an old migration — append a new one.
const MIGRATIONS: string[] = [
  `
  CREATE TABLE notes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    body       TEXT    NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  -- Keyword index. remove_diacritics lets "semistan" find "Şemistan".
  CREATE VIRTUAL TABLE notes_fts USING fts5(
    body,
    content='notes',
    content_rowid='id',
    tokenize='unicode61 remove_diacritics 2'
  );
  CREATE TRIGGER notes_ai AFTER INSERT ON notes BEGIN
    INSERT INTO notes_fts(rowid, body) VALUES (new.id, new.body);
  END;
  CREATE TRIGGER notes_ad AFTER DELETE ON notes BEGIN
    INSERT INTO notes_fts(notes_fts, rowid, body) VALUES ('delete', old.id, old.body);
  END;
  CREATE TRIGGER notes_au AFTER UPDATE ON notes BEGIN
    INSERT INTO notes_fts(notes_fts, rowid, body) VALUES ('delete', old.id, old.body);
    INSERT INTO notes_fts(rowid, body) VALUES (new.id, new.body);
  END;

  -- Meaning index. One row per chunk of a note.
  CREATE TABLE chunks (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    text    TEXT    NOT NULL,
    model   TEXT,
    dims    INTEGER,
    vector  BLOB,                       -- normalized float32
    status  TEXT    NOT NULL DEFAULT 'pending'  -- pending | done | failed
  );
  CREATE INDEX chunks_note_idx ON chunks(note_id);
  CREATE INDEX chunks_status_idx ON chunks(status);

  CREATE TABLE messages (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    role       TEXT    NOT NULL,        -- user | assistant
    content    TEXT    NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE kv (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  // v2: photos, learned facts, weekly recaps, scheduled check-ins
  `
  CREATE TABLE photos (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    note_id    INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    file       TEXT    NOT NULL,        -- file name inside the app's photos folder
    caption    TEXT,                    -- written by the AI, searchable
    created_at INTEGER NOT NULL
  );
  CREATE INDEX photos_note_idx ON photos(note_id);

  CREATE TABLE facts (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    note_id    INTEGER REFERENCES notes(id) ON DELETE CASCADE,
    kind       TEXT    NOT NULL,        -- person | place | goal | plan | habit | preference | event | feeling
    text       TEXT    NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX facts_note_idx ON facts(note_id);
  ALTER TABLE notes ADD COLUMN facts_status TEXT NOT NULL DEFAULT 'pending';

  CREATE TABLE recaps (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    week_start INTEGER NOT NULL UNIQUE, -- Monday 00:00, local time
    body       TEXT    NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE checkins (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    fire_at         INTEGER NOT NULL UNIQUE,
    body            TEXT    NOT NULL,
    notification_id TEXT,
    delivered       INTEGER NOT NULL DEFAULT 0
  );
  `,
  // v3: mood, who a fact is about, goals, video ideas. Every entry gets re-read once.
  `
  ALTER TABLE notes ADD COLUMN mood INTEGER;          -- 1 (awful) … 5 (great)
  ALTER TABLE notes ADD COLUMN mood_label TEXT;       -- one word, e.g. "tired"
  ALTER TABLE facts ADD COLUMN subject TEXT;          -- person / pet / place the fact is about
  CREATE INDEX facts_subject_idx ON facts(subject);

  CREATE TABLE goals (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT    NOT NULL,
    created_at INTEGER NOT NULL,
    done       INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE note_goals (
    note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    goal_id INTEGER NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    PRIMARY KEY (note_id, goal_id)
  );

  CREATE TABLE ideas (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    note_id    INTEGER REFERENCES notes(id) ON DELETE SET NULL,
    text       TEXT    NOT NULL,
    done       INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );

  UPDATE notes SET facts_status = 'pending';
  `,
  // v4: AI day plans for days off
  `
  CREATE TABLE plans (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    day        INTEGER NOT NULL UNIQUE,  -- local midnight of the planned day
    body       TEXT    NOT NULL,         -- JSON: weather, intro, items (with done flags), sources
    created_at INTEGER NOT NULL
  );
  `,
  // v5: things the friend decided to look up for you, and an outbox kind (check-in vs daily digest)
  `
  CREATE TABLE research (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    note_id    INTEGER REFERENCES notes(id) ON DELETE SET NULL,
    topic      TEXT    NOT NULL,         -- shown to you, e.g. "2027 Honda PCX release"
    query      TEXT    NOT NULL,         -- what gets searched
    why        TEXT,                     -- what in the entry made it worth looking up
    status     TEXT    NOT NULL DEFAULT 'pending',  -- pending | done | failed | skipped
    result     TEXT,                     -- short summary in the friend's voice
    sources    TEXT,                     -- JSON [{title, uri}]
    digested   INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    done_at    INTEGER
  );
  CREATE INDEX research_status_idx ON research(status);
  ALTER TABLE checkins ADD COLUMN kind TEXT NOT NULL DEFAULT 'checkin';
  `,
  // v6: chat sessions (old messages move into one chat), memory from chats, and Reads
  `
  CREATE TABLE chats (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    learned_at INTEGER                 -- when facts/topics were last pulled out of it
  );
  ALTER TABLE messages ADD COLUMN chat_id INTEGER REFERENCES chats(id) ON DELETE CASCADE;
  INSERT INTO chats(title, created_at, updated_at)
    SELECT 'Earlier chat', mn, mx FROM (SELECT min(created_at) AS mn, max(created_at) AS mx, count(*) AS n FROM messages) WHERE n > 0;
  UPDATE messages SET chat_id = (SELECT max(id) FROM chats) WHERE chat_id IS NULL;
  CREATE INDEX messages_chat_idx ON messages(chat_id);

  -- facts can come from a chat too; deleting the chat forgets them
  ALTER TABLE facts ADD COLUMN chat_id INTEGER REFERENCES chats(id) ON DELETE CASCADE;

  CREATE TABLE reads (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id    INTEGER REFERENCES chats(id) ON DELETE SET NULL,
    topic      TEXT    NOT NULL,
    angles     TEXT    NOT NULL,         -- JSON: 3 things to search for
    why        TEXT,
    status     TEXT    NOT NULL DEFAULT 'pending',  -- pending | done | failed | skipped
    body       TEXT,                     -- JSON article once written
    opened     INTEGER NOT NULL DEFAULT 0,
    digested   INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    done_at    INTEGER
  );
  `,
  // v7: the song you were listening to when you wrote an entry (Spotify track as JSON)
  `
  ALTER TABLE notes ADD COLUMN song TEXT;
  `,
  // v8: what every AI call used (tokens, searches), for the Usage page in Insights
  `
  CREATE TABLE usage (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    at       INTEGER NOT NULL,
    provider TEXT    NOT NULL,          -- gemini | anthropic | xai
    model    TEXT    NOT NULL,
    feature  TEXT    NOT NULL,          -- chat, radio, voice, reads, …
    input    INTEGER NOT NULL DEFAULT 0, -- tokens in
    output   INTEGER NOT NULL DEFAULT 0, -- tokens out, thinking and audio included
    searches INTEGER NOT NULL DEFAULT 0  -- Google searches (billed per search)
  );
  CREATE INDEX usage_at ON usage(at);
  `,
  // v9: the big moments of your life (a new job, a move, a graduation), suggested by the AI and approved by you
  `
  CREATE TABLE milestones (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    date       INTEGER NOT NULL,          -- when it happened (ms)
    precision  TEXT    NOT NULL DEFAULT 'day', -- day | month | year: how exactly the date is known
    title      TEXT    NOT NULL,
    story      TEXT,
    emoji      TEXT,
    big        INTEGER NOT NULL DEFAULT 0, -- 1 = a life chapter, 0 = a notable moment
    status     TEXT    NOT NULL DEFAULT 'pending', -- pending (a suggestion) | saved
    note_id    INTEGER,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX milestones_date ON milestones(date);
  `,
  // v10: every notification the app sends, for the 🔔 inbox (scheduled ones show once their time comes)
  `
  CREATE TABLE inbox (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    notification_id TEXT,
    kind            TEXT    NOT NULL,
    title           TEXT    NOT NULL,
    body            TEXT    NOT NULL,
    data            TEXT,               -- JSON: where tapping it goes
    at              INTEGER NOT NULL,   -- when it shows up
    read            INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX inbox_at ON inbox(at);
  `,
  // v11: Radar, the topic news feed (a sub-app that moves to its own server later: its tables stand alone)
  `
  CREATE TABLE radar_topics (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    slug          TEXT    NOT NULL UNIQUE,
    name          TEXT    NOT NULL,
    color         TEXT    NOT NULL,
    keywords      TEXT    NOT NULL DEFAULT '[]', -- JSON string[]
    exclude_words TEXT    NOT NULL DEFAULT '[]',
    sources       TEXT    NOT NULL DEFAULT '{}', -- JSON TopicSources
    position      INTEGER NOT NULL DEFAULT 0,
    created_at    INTEGER NOT NULL
  );
  CREATE TABLE radar_items (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    topic_id       INTEGER NOT NULL REFERENCES radar_topics(id) ON DELETE CASCADE,
    source_id      TEXT    NOT NULL, -- bing-news, hacker-news, youtube, github, mastodon
    type           TEXT    NOT NULL,
    source_name    TEXT,
    title          TEXT    NOT NULL,
    snippet        TEXT,
    url            TEXT    NOT NULL,
    thumbnail_url  TEXT,
    media_url      TEXT,
    author         TEXT,
    author_avatar  TEXT,
    score          INTEGER,
    comment_count  INTEGER,
    published_at   INTEGER NOT NULL,
    fetched_at     INTEGER NOT NULL,
    story_id       INTEGER, -- the lead item this one joined ("· N sources"); NULL = it is a lead
    domain         TEXT,
    saved_at       INTEGER,
    read_at        INTEGER,
    summary        TEXT,    -- AI TL;DR bullets, one per line
    summary_basis  TEXT,
    summary_by     TEXT,
    UNIQUE (topic_id, url)
  );
  CREATE INDEX radar_items_feed ON radar_items(published_at DESC);
  CREATE INDEX radar_items_story ON radar_items(story_id);
  CREATE TABLE radar_sites (
    domain TEXT PRIMARY KEY,
    ok     INTEGER NOT NULL DEFAULT 0, -- reads that worked
    fail   INTEGER NOT NULL DEFAULT 0, -- paywall, login wall, needs JavaScript
    hidden INTEGER NOT NULL DEFAULT 0  -- "Never show this site"
  );
  `,
  // v12: Studio, documentaries for the YouTube channel (research → script → publish kit), and its idea list
  `
  CREATE TABLE studio_projects (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    topic      TEXT    NOT NULL,
    angle      TEXT,              -- what to focus on
    minutes    INTEGER NOT NULL DEFAULT 10,
    status     TEXT    NOT NULL DEFAULT 'new', -- new | researching | researched | writing | ready | error
    step       TEXT,              -- what it's doing right now
    error      TEXT,
    research   TEXT,              -- JSON Research (notes with sources)
    script     TEXT,              -- Markdown scenes
    kit        TEXT,              -- JSON Kit (titles, description, tags, thumbnail text, Shorts)
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE studio_ideas (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT    NOT NULL,
    why        TEXT    NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );
  `,
  // v13: your listening history (Spotify plays, kept by Lifelog every few hours, plus an optional import of
  // Spotify's "Extended streaming history"). slot = played_at / 2 min: the same play from both sources is kept once
  `
  CREATE TABLE IF NOT EXISTS listens (
    track_id  TEXT    NOT NULL,
    name      TEXT    NOT NULL,
    artist    TEXT    NOT NULL,
    played_at INTEGER NOT NULL,
    slot      INTEGER NOT NULL,
    ms_played INTEGER,
    source    TEXT    NOT NULL DEFAULT 'api',
    PRIMARY KEY (track_id, slot)
  );
  CREATE INDEX IF NOT EXISTS listens_time ON listens (played_at);
  `,
  // v14: Studio script versions: every AI rewrite (and your edits before it) is kept, to see what changed
  // and to go back to any of them
  `
  CREATE TABLE IF NOT EXISTS studio_versions (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES studio_projects(id) ON DELETE CASCADE,
    script     TEXT    NOT NULL,
    label      TEXT    NOT NULL, -- what made it: "First script", "AI: make scene 3 funnier", "Your edits"
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS studio_versions_project ON studio_versions (project_id, id);
  `,
  // v15: what the listening stats need to know about a song or an artist beyond the play itself (Spotify's plays
  // carry no length, cover or year; artists no photo), looked up once and kept
  `
  CREATE TABLE IF NOT EXISTS track_meta (
    track_id    TEXT PRIMARY KEY,
    duration_ms INTEGER,
    image       TEXT,
    album       TEXT,
    year        INTEGER
  );
  CREATE TABLE IF NOT EXISTS artist_meta (
    artist TEXT PRIMARY KEY, -- lower case, the first credited artist
    image  TEXT
  );
  `,
  // comic strips of the funny moments in the journal (lib/comics): kept for good, the picture is a file
  `
  CREATE TABLE IF NOT EXISTS comics (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    note_id INTEGER,                -- the entry it's about (the comic stays if the entry goes)
    title   TEXT    NOT NULL,
    script  TEXT    NOT NULL,       -- JSON: the panels as written
    file    TEXT    NOT NULL,       -- in the app's comics folder
    at      INTEGER NOT NULL
  );
  `,
  // My YouTube: the videos you keep yourself (lib/myVideos); they stream from YouTube, only the link is kept
  `
  CREATE TABLE IF NOT EXISTS my_videos (
    video_id TEXT PRIMARY KEY,      -- YouTube's 11-character id
    title    TEXT,
    author   TEXT,
    added_at INTEGER NOT NULL
  );
  `,
];

export async function migrate(db: SQLiteDatabase): Promise<void> {
  // busy_timeout: the background task and the open app may both use the database at once
  await db.execAsync('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  let version = row?.user_version ?? 0;
  while (version < MIGRATIONS.length) {
    const sql = MIGRATIONS[version];
    const next = version + 1;
    await db.withTransactionAsync(async () => {
      await db.execAsync(sql);
      await db.execAsync(`PRAGMA user_version = ${next}`);
    });
    version = next;
  }
}

// --- tiny key/value store for non-secret settings (profile, model names) ---

export async function getSetting(db: SQLiteDatabase, key: string, fallback = ''): Promise<string> {
  const row = await db.getFirstAsync<{ value: string }>('SELECT value FROM kv WHERE key = ?', key);
  return row?.value ?? fallback;
}

export async function setSetting(db: SQLiteDatabase, key: string, value: string): Promise<void> {
  await db.runAsync(
    'INSERT INTO kv(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    key,
    value,
  );
}

/**
 * A background job failed on one item: counts the try and says whether to give up on it, so one
 * broken photo or entry can't be sent to the AI (and billed) on every app open forever.
 * Being offline or out of credits doesn't count: that's not the item's fault.
 */
export async function tooManyTries(db: SQLiteDatabase, key: string, error: unknown, max = 3): Promise<boolean> {
  // not the item's fault: offline, out of credits / quota, or a key problem. Those never count,
  // or running out of credits for a few days would quietly give up on everything waiting
  if (/network request failed|failed to fetch|timeout|offline/i.test(String(error))) return false;
  if (/\b(401|402|403|429)\b|quota|billing|credit|RESOURCE_EXHAUSTED|API key|permission/i.test(String(error))) return false;
  const tries = Number(await getSetting(db, `tries.${key}`, '0')) + 1;
  await setSetting(db, `tries.${key}`, String(tries));
  return tries >= max;
}

/**
 * A cheap fingerprint of "has anything been written since?": this connection's write count plus
 * SQLite's data_version (which moves when another connection, like the background task, commits).
 */
export async function changeStamp(db: SQLiteDatabase): Promise<string> {
  const r = await db.getFirstAsync<{ t: number; v: number }>('SELECT total_changes() AS t, (SELECT data_version FROM pragma_data_version) AS v');
  return `${r?.t}|${r?.v}`;
}
