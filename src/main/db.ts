import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type {
  Meeting,
  MeetingPatch,
  MeetingSummary,
  NewTranscriptSegment,
  Settings,
  TranscriptSegment,
} from '../shared/types'
import { DEFAULT_SETTINGS } from '../shared/defaults'

/** Markers wrapped around search matches in snippets. The renderer swaps them for <mark>. */
export const MATCH_START = '\u0001'
export const MATCH_END = '\u0002'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meetings (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  enhanced_notes TEXT,
  template_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS transcript_segments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  speaker TEXT NOT NULL,
  start_ms INTEGER NOT NULL,
  end_ms INTEGER NOT NULL,
  text TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS transcript_meeting ON transcript_segments(meeting_id, start_ms);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE VIRTUAL TABLE IF NOT EXISTS meetings_fts USING fts5(
  meeting_id UNINDEXED, title, notes, enhanced, transcript, tokenize = 'porter unicode61'
);
`

interface MeetingRow {
  id: string
  title: string
  created_at: number
  updated_at: number
  notes: string
  enhanced_notes: string | null
  template_id: string
}

function toMeeting(row: MeetingRow): Meeting {
  return {
    id: row.id,
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    notes: row.notes,
    enhancedNotes: row.enhanced_notes,
    templateId: row.template_id,
  }
}

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
}

/**
 * Converts the HTML that earlier versions stored (TipTap output: paragraphs, headings, lists,
 * bold, italic) to Markdown. Only used to migrate old databases.
 */
export function htmlToMarkdown(html: string): string {
  /** Open lists, innermost last, with the next number for ordered ones. */
  const lists: { ordered: boolean; next: number }[] = []
  let out = ''
  for (const token of html.split(/(<[^>]+>)/)) {
    const tag = /^<(\/?)(\w+)/.exec(token)
    if (!tag) {
      out += token
      continue
    }
    const closing = tag[1] === '/'
    const name = tag[2].toLowerCase()
    if (/^h[1-6]$/.test(name)) out += closing ? '\n\n' : `${'#'.repeat(Number(name[1]))} `
    else if (name === 'strong' || name === 'b') out += '**'
    else if (name === 'em' || name === 'i') out += '*'
    else if (name === 'ul' || name === 'ol') {
      if (closing) {
        lists.pop()
        if (!lists.length) out += '\n'
      } else lists.push({ ordered: name === 'ol', next: 1 })
    } else if (name === 'li') {
      const list = lists.at(-1)
      if (closing) out += '\n'
      else if (list) {
        out += '  '.repeat(lists.length - 1) + (list.ordered ? `${list.next++}. ` : '- ')
      }
    } else if (name === 'p' && closing && !lists.length) out += '\n\n'
    else if (name === 'br') out += '\n'
  }
  return decodeEntities(out)
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Strips Markdown syntax, for the search index and its snippets. */
export function markdownToText(markdown: string): string {
  return markdown
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*(?:[-*+]|\d+\.)\s+(?:\[[ xX]\]\s+)?/gm, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|\*|_|~~|`)/g, '')
    .replace(/^\s*>\s?/gm, '')
}

/** Turns free text into an FTS5 query that prefix-matches every word. */
export function toFtsQuery(input: string): string {
  return input
    .split(/\s+/)
    .map((word) => word.replace(/"/g, ''))
    .filter(Boolean)
    .map((word) => `"${word}"*`)
    .join(' ')
}

export class Store {
  private db: DatabaseSync
  /** Called after a meeting, its notes or its transcript change, or it is deleted. */
  onChange: ((meetingId: string) => void) | undefined

  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
    this.db.exec(SCHEMA)
    this.migrate()
  }

  /** Schema changes, tracked with SQLite's user_version. */
  private migrate(): void {
    const { user_version: version } = this.db.prepare('PRAGMA user_version').get() as {
      user_version: number
    }
    if (version < 1) {
      // Version 1: notes are stored as Markdown instead of HTML.
      const rows = this.db.prepare('SELECT id, notes, enhanced_notes FROM meetings').all() as {
        id: string
        notes: string
        enhanced_notes: string | null
      }[]
      const update = this.db.prepare(
        'UPDATE meetings SET notes = ?, enhanced_notes = ? WHERE id = ?',
      )
      const isHtml = (text: string | null): text is string => !!text && /^\s*</.test(text)
      for (const row of rows) {
        if (!isHtml(row.notes) && !isHtml(row.enhanced_notes)) continue
        update.run(
          isHtml(row.notes) ? htmlToMarkdown(row.notes) : row.notes,
          isHtml(row.enhanced_notes) ? htmlToMarkdown(row.enhanced_notes) : row.enhanced_notes,
          row.id,
        )
        this.refreshSearchIndex(row.id)
      }
      this.db.exec('PRAGMA user_version = 1')
    }
    if (version < 2) {
      // Version 2: where each meeting was last written in the notes folder.
      const columns = this.db.prepare('PRAGMA table_info(meetings)').all() as { name: string }[]
      if (!columns.some((c) => c.name === 'export_path'))
        this.db.exec('ALTER TABLE meetings ADD COLUMN export_path TEXT')
      this.db.exec('PRAGMA user_version = 2')
    }
  }

  /** The file the meeting was last written to in the notes folder, if any. */
  getExportPath(id: string): string | null {
    const row = this.db.prepare('SELECT export_path FROM meetings WHERE id = ?').get(id) as
      { export_path: string | null } | undefined
    return row?.export_path ?? null
  }

  setExportPath(id: string, path: string | null): void {
    this.db.prepare('UPDATE meetings SET export_path = ? WHERE id = ?').run(path, id)
  }

  /** Whether another meeting has been written to this path. */
  isExportPathTaken(path: string, exceptId: string): boolean {
    return !!this.db
      .prepare('SELECT 1 FROM meetings WHERE export_path = ? AND id != ?')
      .get(path, exceptId)
  }

  meetingIds(): string[] {
    return (this.db.prepare('SELECT id FROM meetings').all() as { id: string }[]).map((r) => r.id)
  }

  close(): void {
    this.db.close()
  }

  createMeeting(templateId: string): Meeting {
    const now = Date.now()
    const meeting: Meeting = {
      id: randomUUID(),
      title: '',
      createdAt: now,
      updatedAt: now,
      notes: '',
      enhancedNotes: null,
      templateId,
    }
    this.db
      .prepare(
        `INSERT INTO meetings (id, title, created_at, updated_at, notes, enhanced_notes, template_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(meeting.id, meeting.title, now, now, meeting.notes, null, templateId)
    this.refreshSearchIndex(meeting.id)
    return meeting
  }

  getMeeting(id: string): Meeting | null {
    const row = this.db.prepare('SELECT * FROM meetings WHERE id = ?').get(id) as
      MeetingRow | undefined
    return row ? toMeeting(row) : null
  }

  updateMeeting(id: string, patch: MeetingPatch): Meeting | null {
    const current = this.getMeeting(id)
    if (!current) return null
    const next: Meeting = { ...current, ...patch, updatedAt: Date.now() }
    this.db
      .prepare(
        `UPDATE meetings SET title = ?, notes = ?, enhanced_notes = ?, template_id = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(next.title, next.notes, next.enhancedNotes, next.templateId, next.updatedAt, id)
    this.refreshSearchIndex(id)
    this.onChange?.(id)
    return next
  }

  deleteMeeting(id: string): void {
    this.db.prepare('DELETE FROM meetings WHERE id = ?').run(id)
    this.db.prepare('DELETE FROM meetings_fts WHERE meeting_id = ?').run(id)
  }

  listMeetings(query?: string): MeetingSummary[] {
    const fts = query ? toFtsQuery(query) : ''
    if (!fts) {
      return this.db
        .prepare('SELECT id, title, created_at, updated_at FROM meetings ORDER BY created_at DESC')
        .all()
        .map((row) => {
          const r = row as unknown as MeetingRow
          return { id: r.id, title: r.title, createdAt: r.created_at, updatedAt: r.updated_at }
        })
    }
    return this.db
      .prepare(
        `SELECT m.id, m.title, m.created_at, m.updated_at,
           snippet(meetings_fts, -1, ?, ?, '…', 12) AS snippet
         FROM meetings_fts JOIN meetings m ON m.id = meetings_fts.meeting_id
         WHERE meetings_fts MATCH ?
         ORDER BY rank`,
      )
      .all(MATCH_START, MATCH_END, fts)
      .map((row) => {
        const r = row as unknown as MeetingRow & { snippet: string }
        return {
          id: r.id,
          title: r.title,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
          snippet: r.snippet,
        }
      })
  }

  appendTranscript(segments: NewTranscriptSegment[]): TranscriptSegment[] {
    const insert = this.db.prepare(
      `INSERT INTO transcript_segments (meeting_id, speaker, start_ms, end_ms, text)
       VALUES (?, ?, ?, ?, ?)`,
    )
    const saved = segments.map((s) => {
      const result = insert.run(s.meetingId, s.speaker, s.startMs, s.endMs, s.text)
      return { ...s, id: Number(result.lastInsertRowid) }
    })
    for (const meetingId of new Set(segments.map((s) => s.meetingId))) {
      this.refreshSearchIndex(meetingId)
      this.onChange?.(meetingId)
    }
    return saved
  }

  /**
   * Replaces the segments that start within [fromMs, toMs] (one recording session) with a new
   * transcription of the same audio.
   */
  replaceTranscript(
    meetingId: string,
    fromMs: number,
    toMs: number,
    segments: NewTranscriptSegment[],
  ): TranscriptSegment[] {
    this.db.exec('BEGIN')
    try {
      this.db
        .prepare(
          'DELETE FROM transcript_segments WHERE meeting_id = ? AND start_ms >= ? AND start_ms <= ?',
        )
        .run(meetingId, fromMs, toMs)
      const saved = this.appendTranscript(segments)
      // Also covers an empty replacement, which appendTranscript does not index.
      this.refreshSearchIndex(meetingId)
      this.onChange?.(meetingId)
      this.db.exec('COMMIT')
      return saved
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }

  listTranscript(meetingId: string): TranscriptSegment[] {
    return this.db
      .prepare(
        `SELECT id, meeting_id, speaker, start_ms, end_ms, text FROM transcript_segments
         WHERE meeting_id = ? ORDER BY start_ms, id`,
      )
      .all(meetingId)
      .map((row) => {
        const r = row as Record<string, unknown>
        return {
          id: r.id as number,
          meetingId: r.meeting_id as string,
          speaker: r.speaker as TranscriptSegment['speaker'],
          startMs: r.start_ms as number,
          endMs: r.end_ms as number,
          text: r.text as string,
        }
      })
  }

  getSettings(): Settings {
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as {
      key: string
      value: string
    }[]
    const stored = Object.fromEntries(rows.map((r) => [r.key, JSON.parse(r.value)]))
    return { ...DEFAULT_SETTINGS, ...stored }
  }

  updateSettings(patch: Partial<Settings>): Settings {
    const upsert = this.db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    )
    for (const [key, value] of Object.entries(patch)) upsert.run(key, JSON.stringify(value))
    return this.getSettings()
  }

  private refreshSearchIndex(meetingId: string): void {
    const meeting = this.getMeeting(meetingId)
    this.db.prepare('DELETE FROM meetings_fts WHERE meeting_id = ?').run(meetingId)
    if (!meeting) return
    const transcript = this.listTranscript(meetingId)
      .map((s) => s.text)
      .join(' ')
    this.db
      .prepare(
        'INSERT INTO meetings_fts (meeting_id, title, notes, enhanced, transcript) VALUES (?, ?, ?, ?, ?)',
      )
      .run(
        meetingId,
        meeting.title,
        markdownToText(meeting.notes),
        markdownToText(meeting.enhancedNotes ?? ''),
        transcript,
      )
  }
}
