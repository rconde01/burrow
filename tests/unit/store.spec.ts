import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { DatabaseSync } from 'node:sqlite'
import { MATCH_END, MATCH_START, Store } from '../../src/main/db'

let dir: string
let store: Store

test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'burrow-test-'))
  store = new Store(join(dir, 'test.db'))
})

test.afterEach(() => {
  store.close()
  rmSync(dir, { recursive: true, force: true })
})

test('creates, updates and lists meetings newest first', () => {
  const a = store.createMeeting('general')
  const b = store.createMeeting('standup')
  store.updateMeeting(a.id, { title: 'Planning', notes: '- Budget' })
  const list = store.listMeetings()
  expect(list.map((m) => m.id).sort()).toEqual([a.id, b.id].sort())
  expect(store.getMeeting(a.id)).toMatchObject({ title: 'Planning', notes: '- Budget' })
})

test('searches titles, notes and transcripts', () => {
  const m = store.createMeeting('general')
  store.updateMeeting(m.id, { title: 'Roadmap review', notes: '- **Hiring** plan' })
  store.appendTranscript([
    {
      meetingId: m.id,
      speaker: 'them',
      startMs: 0,
      endMs: 1000,
      text: 'We should ship the beta in March',
    },
  ])
  expect(store.listMeetings('roadm')).toHaveLength(1)
  expect(store.listMeetings('hiring')).toHaveLength(1)
  const [hit] = store.listMeetings('march')
  expect(hit.snippet).toContain(`${MATCH_START}March${MATCH_END}`)
  expect(store.listMeetings('nonexistent')).toHaveLength(0)
})

test('deleting a meeting removes its transcript and search entry', () => {
  const m = store.createMeeting('general')
  store.appendTranscript([{ meetingId: m.id, speaker: 'me', startMs: 0, endMs: 1, text: 'hello' }])
  store.deleteMeeting(m.id)
  expect(store.listTranscript(m.id)).toEqual([])
  expect(store.listMeetings('hello')).toEqual([])
})

test('settings merge over defaults', () => {
  expect(store.getSettings().llmProvider).toBe('local')
  store.updateSettings({ llmProvider: 'openai-compatible' })
  expect(store.getSettings()).toMatchObject({
    llmProvider: 'openai-compatible',
    captureSystemAudio: true,
  })
})

test('migrates HTML notes from older databases to Markdown', () => {
  const m = store.createMeeting('general')
  store.close()
  // Simulate a version 0 database, which stored HTML.
  const raw = new DatabaseSync(join(dir, 'test.db'))
  raw
    .prepare('UPDATE meetings SET notes = ?, enhanced_notes = ? WHERE id = ?')
    .run('<p>Budget <strong>Q3</strong></p>', '<h2>Summary</h2><p>Done</p>', m.id)
  raw.exec('PRAGMA user_version = 0')
  raw.close()

  store = new Store(join(dir, 'test.db'))
  expect(store.getMeeting(m.id)).toMatchObject({
    notes: 'Budget **Q3**',
    enhancedNotes: '## Summary\n\nDone',
  })
  expect(store.listMeetings('budget')).toHaveLength(1)
})

test('adds the export path column to version 1 databases', () => {
  const m = store.createMeeting('general')
  store.close()
  const raw = new DatabaseSync(join(dir, 'test.db'))
  raw.exec('ALTER TABLE meetings DROP COLUMN export_path; PRAGMA user_version = 1')
  raw.close()

  store = new Store(join(dir, 'test.db'))
  store.setExportPath(m.id, '/notes/a.md')
  expect(store.getExportPath(m.id)).toBe('/notes/a.md')
})
