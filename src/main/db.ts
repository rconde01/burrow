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

export function htmlToText(html: string): string {
  return html
    .replace(/<(br|\/p|\/li|\/h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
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

  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
    this.db.exec(SCHEMA)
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
    }
    return saved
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
        htmlToText(meeting.notes),
        meeting.enhancedNotes ?? '',
        transcript,
      )
  }
}
