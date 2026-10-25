import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { Store } from '../../src/main/db'
import { meetingRelativePath, NotesFolder, shortSummary } from '../../src/main/notes-folder'
import type { Meeting } from '../../src/shared/types'

let dir: string
let root: string
let store: Store
let folder: NotesFolder

// 25 October 2026, 14:30 local time.
const CREATED = new Date(2026, 9, 25, 14, 30).getTime()

test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'burrow-notes-'))
  root = join(dir, 'Notes')
  store = new Store(join(dir, 'test.db'))
  store.updateSettings({ notesFolder: root })
  folder = new NotesFolder(store, () => store.getSettings(), 0)
})

test.afterEach(() => {
  store.close()
  rmSync(dir, { recursive: true, force: true })
})

function meeting(patch: Partial<Meeting> = {}): Meeting {
  return {
    id: 'm',
    title: '',
    createdAt: CREATED,
    updatedAt: CREATED,
    notes: '',
    enhancedNotes: null,
    templateId: 'general',
    ...patch,
  }
}

const monthDir = (): string => join(root, '2026', '10')
const files = (): string[] => (existsSync(monthDir()) ? readdirSync(monthDir()).sort() : [])

/** A meeting created at CREATED, so file names are predictable. */
function createMeeting(): string {
  const { id } = store.createMeeting('general')
  ;(store as unknown as { db: { prepare(sql: string): { run(...a: unknown[]): void } } }).db
    .prepare('UPDATE meetings SET created_at = ? WHERE id = ?')
    .run(CREATED, id)
  return id
}

test('file paths use year and month folders, then the date, time and title', () => {
  expect(meetingRelativePath(meeting({ title: 'Quarterly planning' }))).toBe(
    join('2026', '10', '2026-10-25 1430 Quarterly planning.md'),
  )
  expect(meetingRelativePath(meeting())).toBe(
    join('2026', '10', '2026-10-25 1430 Untitled meeting.md'),
  )
})

test('summaries are safe file names and kept short', () => {
  expect(shortSummary('Q3: budget / hiring?')).toBe('Q3 budget hiring')
  expect(shortSummary('Ends with dots...')).toBe('Ends with dots')
  const long = shortSummary(
    'A very long meeting title that goes on and on about many different topics',
  )
  expect(long.length).toBeLessThanOrEqual(60)
  expect(long).toBe('A very long meeting title that goes on and on about many')
})

test('writes, updates, renames and deletes a meeting file', async () => {
  const id = createMeeting()
  await folder.sync(id)
  expect(files()).toEqual([]) // empty meetings get no file

  store.updateMeeting(id, { title: 'Launch sync', notes: '- beta date?' })
  store.appendTranscript([
    { meetingId: id, speaker: 'them', startMs: 5000, endMs: 6000, text: 'Ship it on March 4.' },
  ])
  await folder.sync(id)
  expect(files()).toEqual(['2026-10-25 1430 Launch sync.md'])
  const text = readFileSync(join(monthDir(), files()[0]), 'utf8')
  expect(text).toContain('title: "Launch sync"')
  expect(text).toContain(`burrow_id: ${id}`)
  expect(text).toContain('template: "General meeting"')
  expect(text).toContain(
    '# Launch sync\n\n- beta date?\n\n## Transcript\n\n- [0:05] Them: Ship it on March 4.\n',
  )

  store.updateMeeting(id, {
    title: 'Beta launch',
    enhancedNotes: '## Summary\n\nShipping March 4.',
  })
  await folder.sync(id)
  expect(files()).toEqual(['2026-10-25 1430 Beta launch.md'])
  const renamed = readFileSync(join(monthDir(), files()[0]), 'utf8')
  expect(renamed).toContain(
    '# Beta launch\n\n## Summary\n\nShipping March 4.\n\n## My notes\n\n- beta date?',
  )

  store.updateSettings({ notesFolderTranscript: false })
  await folder.sync(id)
  expect(readFileSync(join(monthDir(), files()[0]), 'utf8')).not.toContain('Transcript')

  await folder.remove(id)
  expect(files()).toEqual([])
})

test('numbers clashing names and leaves other files alone', async () => {
  const a = createMeeting()
  const b = createMeeting()
  store.updateMeeting(a, { title: 'Standup' })
  store.updateMeeting(b, { title: 'Standup' })
  await folder.syncAll()
  expect(files()).toEqual(['2026-10-25 1430 Standup (2).md', '2026-10-25 1430 Standup.md'])

  // A file the user made with the name a meeting would get is not overwritten.
  writeFileSync(join(monthDir(), '2026-10-25 1430 Retro.md'), 'mine')
  const before = store.getExportPath(a)!
  store.updateMeeting(a, { title: 'Retro' })
  await folder.sync(a)
  expect(readFileSync(join(monthDir(), '2026-10-25 1430 Retro.md'), 'utf8')).toBe('mine')
  expect(files()).toContain('2026-10-25 1430 Retro (2).md')
  // The renamed meeting's old file is gone; the other meeting's is untouched.
  expect(existsSync(before)).toBe(false)
  expect(existsSync(store.getExportPath(b)!)).toBe(true)
})

test('store changes schedule writes, and flush writes them', async () => {
  const id = createMeeting()
  store.onChange = (meetingId) => folder.schedule(meetingId)
  store.updateMeeting(id, { title: 'Scheduled' })
  await folder.flush()
  expect(files()).toEqual(['2026-10-25 1430 Scheduled.md'])
})

test('reports errors instead of throwing', async () => {
  writeFileSync(root, 'not a folder')
  const id = createMeeting()
  store.updateMeeting(id, { title: 'Blocked' })
  await folder.sync(id)
  expect(folder.lastError).toBeTruthy()
})
