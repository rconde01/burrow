import { existsSync } from 'node:fs'
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { TEMPLATES } from '../shared/defaults'
import type { Meeting, Settings, TranscriptSegment } from '../shared/types'
import type { Store } from './db'
import { formatTranscript } from './prompts'

/** Longest summary part of a file name, so paths stay well within OS limits. */
const MAX_SUMMARY_LENGTH = 60
/** Meetings change often while recording, so writes are batched. */
const WRITE_DELAY_MS = 1500

const pad = (n: number): string => n.toString().padStart(2, '0')

/** Characters that are not allowed in file names on Windows, macOS or Linux. */
function safeFileName(text: string): string {
  return (
    text
      // eslint-disable-next-line no-control-regex
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      // Windows drops trailing dots and spaces.
      .replace(/[. ]+$/, '')
  )
}

/** A few words for the file name: the title, cut at a word boundary. */
export function shortSummary(title: string): string {
  const text = safeFileName(title) || 'Untitled meeting'
  if (text.length <= MAX_SUMMARY_LENGTH) return text
  const cut = text.slice(0, MAX_SUMMARY_LENGTH + 1)
  const space = cut.lastIndexOf(' ')
  return (space > 20 ? cut.slice(0, space) : cut.slice(0, MAX_SUMMARY_LENGTH)).trim()
}

/** `2026/10/2026-10-25 1430 Quarterly planning.md`, in local time, relative to the root. */
export function meetingRelativePath(meeting: Meeting, suffix = ''): string {
  const d = new Date(meeting.createdAt)
  const year = String(d.getFullYear())
  const month = pad(d.getMonth() + 1)
  const stamp = `${year}-${month}-${pad(d.getDate())} ${pad(d.getHours())}${pad(d.getMinutes())}`
  return join(year, month, `${stamp} ${shortSummary(meeting.title)}${suffix}.md`)
}

function yamlString(text: string): string {
  return JSON.stringify(text)
}

/** The meeting as a Markdown document with front matter. */
export function meetingMarkdown(
  meeting: Meeting,
  transcript: TranscriptSegment[],
  options: { includeTranscript: boolean; templateName?: string },
): string {
  const title = meeting.title.trim() || 'Untitled meeting'
  const parts = [
    [
      '---',
      `title: ${yamlString(title)}`,
      `date: ${new Date(meeting.createdAt).toISOString()}`,
      ...(options.templateName ? [`template: ${yamlString(options.templateName)}`] : []),
      `burrow_id: ${meeting.id}`,
      '---',
    ].join('\n'),
    `# ${title}`,
  ]
  const enhanced = meeting.enhancedNotes?.trim()
  const notes = meeting.notes.trim()
  if (enhanced) parts.push(enhanced)
  if (notes) parts.push(enhanced ? `## My notes\n\n${notes}` : notes)
  if (options.includeTranscript && transcript.length) {
    const lines = formatTranscript(transcript).split('\n')
    parts.push(`## Transcript\n\n${lines.map((line) => `- ${line}`).join('\n')}`)
  }
  return `${parts.join('\n\n')}\n`
}

function isInside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return !!rel && !rel.startsWith('..') && !rel.split(sep).includes('..')
}

/**
 * Mirrors meetings into a folder of Markdown files, one way. Each meeting's file is rewritten
 * when the meeting changes, renamed when its title (and so its summary) changes, and deleted
 * with the meeting.
 */
export class NotesFolder {
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  private writing: Promise<unknown> = Promise.resolve()
  /** The last error, shown in Settings. */
  lastError: string | null = null

  constructor(
    private readonly store: Store,
    private readonly settings: () => Settings,
    private readonly delayMs = WRITE_DELAY_MS,
  ) {}

  /** Writes the meeting soon, batching bursts of changes. */
  schedule(meetingId: string): void {
    if (!this.settings().notesFolder) return
    clearTimeout(this.timers.get(meetingId))
    this.timers.set(
      meetingId,
      setTimeout(() => {
        this.timers.delete(meetingId)
        void this.sync(meetingId)
      }, this.delayMs),
    )
  }

  /** Writes every meeting, e.g. after the folder is chosen. */
  async syncAll(): Promise<void> {
    for (const id of this.store.meetingIds()) await this.sync(id)
  }

  /** Writes any scheduled changes now. */
  async flush(): Promise<void> {
    const ids = [...this.timers.keys()]
    for (const id of ids) {
      clearTimeout(this.timers.get(id))
      this.timers.delete(id)
    }
    for (const id of ids) await this.sync(id)
    await this.writing
  }

  /** Brings one meeting's file up to date: written, renamed or deleted. Never throws. */
  sync(meetingId: string): Promise<void> {
    const run = this.writing.then(() => this.syncNow(meetingId))
    this.writing = run.catch(() => undefined)
    return run.then(
      () => void (this.lastError = null),
      (err) => {
        this.lastError = err instanceof Error ? err.message : String(err)
        console.error('Notes folder:', this.lastError)
      },
    )
  }

  /** Deletes a meeting's file. Call before the meeting is deleted from the store. */
  async remove(meetingId: string): Promise<void> {
    clearTimeout(this.timers.get(meetingId))
    this.timers.delete(meetingId)
    const root = this.settings().notesFolder
    const previous = this.store.getExportPath(meetingId)
    if (root && previous && isInside(root, previous)) await unlink(previous).catch(() => undefined)
  }

  private async syncNow(meetingId: string): Promise<void> {
    const settings = this.settings()
    const root = settings.notesFolder
    const meeting = this.store.getMeeting(meetingId)
    if (!root || !meeting) return
    const transcript = this.store.listTranscript(meetingId)
    const previous = this.store.getExportPath(meetingId)
    // Only files Burrow wrote under the current folder are ever renamed or deleted.
    const ours = previous && isInside(root, previous) ? previous : null
    const empty =
      !meeting.title.trim() && !meeting.notes.trim() && !meeting.enhancedNotes && !transcript.length
    if (empty) {
      // Nothing worth a file yet (e.g. a meeting that was just created).
      if (ours) await unlink(ours).catch(() => undefined)
      if (ours) this.store.setExportPath(meetingId, null)
      return
    }

    const path = this.freePath(root, meeting, ours)
    const markdown = meetingMarkdown(meeting, transcript, {
      includeTranscript: settings.notesFolderTranscript,
      templateName: [...TEMPLATES, ...settings.customTemplates].find(
        (t) => t.id === meeting.templateId,
      )?.name,
    })
    await mkdir(dirname(path), { recursive: true })
    // Write to a temporary file first, so a crash never leaves a half-written note.
    const temporary = `${path}.tmp`
    await writeFile(temporary, markdown, 'utf8')
    await rename(temporary, path)
    if (ours && ours !== path) await unlink(ours).catch(() => undefined)
    if (path !== previous) this.store.setExportPath(meetingId, path)
  }

  /** The meeting's path, numbered if another meeting or file already has that name. */
  private freePath(root: string, meeting: Meeting, ours: string | null): string {
    for (let n = 1; ; n++) {
      const path = join(root, meetingRelativePath(meeting, n === 1 ? '' : ` (${n})`))
      if (path === ours) return path
      if (!existsSync(path) && !this.store.isExportPathTaken(path, meeting.id)) return path
    }
  }
}
