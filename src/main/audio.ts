import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  rmSync,
  statSync,
} from 'node:fs'
import { join } from 'node:path'
import type { AudioSession, Speaker } from '../shared/types'

/** Bytes per sample: tracks are 16 kHz mono 16-bit PCM. */
const SAMPLE_BYTES = 2

const TRACK_FILE = /^(\d+)-(me|them)\.pcm$/

/**
 * Meeting audio kept on disk while it waits to be re-transcribed after a recording. Each
 * recording session stores one raw PCM file per speaker, named by the session's start time.
 */
export class AudioStore {
  constructor(readonly dir: string) {}

  private meetingDir(meetingId: string): string {
    // Meeting ids are UUIDs; reject anything that could escape the audio folder.
    if (!/^[\w-]+$/.test(meetingId)) throw new Error('Invalid meeting id')
    return join(this.dir, meetingId)
  }

  private trackPath(meetingId: string, startMs: number, speaker: Speaker): string {
    if (!Number.isInteger(startMs) || (speaker !== 'me' && speaker !== 'them'))
      throw new Error('Invalid audio track')
    return join(this.meetingDir(meetingId), `${startMs}-${speaker}.pcm`)
  }

  /** Appends samples to a track. Synchronous so chunks are written in the order they arrive. */
  append(meetingId: string, startMs: number, speaker: Speaker, pcm: Uint8Array): void {
    mkdirSync(this.meetingDir(meetingId), { recursive: true })
    appendFileSync(this.trackPath(meetingId, startMs, speaker), pcm)
  }

  sessions(meetingId: string): AudioSession[] {
    const dir = this.meetingDir(meetingId)
    if (!existsSync(dir)) return []
    const sessions = new Map<number, AudioSession>()
    for (const name of readdirSync(dir)) {
      const match = TRACK_FILE.exec(name)
      if (!match) continue
      const startMs = Number(match[1])
      const session = sessions.get(startMs) ?? { meetingId, startMs, tracks: [] }
      session.tracks.push({
        speaker: match[2] as Speaker,
        samples: Math.floor(statSync(join(dir, name)).size / SAMPLE_BYTES),
      })
      sessions.set(startMs, session)
    }
    return [...sessions.values()].sort((a, b) => a.startMs - b.startMs)
  }

  /** Reads up to `count` samples of a track, starting at sample `from`. */
  read(
    meetingId: string,
    startMs: number,
    speaker: Speaker,
    from: number,
    count: number,
  ): Uint8Array {
    const fd = openSync(this.trackPath(meetingId, startMs, speaker), 'r')
    try {
      const buffer = Buffer.alloc(count * SAMPLE_BYTES)
      const read = readSync(fd, buffer, 0, buffer.length, from * SAMPLE_BYTES)
      return new Uint8Array(buffer.buffer, buffer.byteOffset, read - (read % SAMPLE_BYTES))
    } finally {
      closeSync(fd)
    }
  }

  /** Deletes one session's audio, or all of the meeting's audio. */
  discard(meetingId: string, startMs?: number): void {
    if (startMs === undefined) {
      rmSync(this.meetingDir(meetingId), { recursive: true, force: true })
      return
    }
    for (const speaker of ['me', 'them'] as const)
      rmSync(this.trackPath(meetingId, startMs, speaker), { force: true })
    const dir = this.meetingDir(meetingId)
    if (existsSync(dir) && !readdirSync(dir).length) rmSync(dir, { recursive: true, force: true })
  }
}
