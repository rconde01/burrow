import { MODEL_CATALOG } from '../../../shared/defaults'
import type { Settings, Speaker, TranscriptSegment } from '../../../shared/types'
import { startCapture, type Capture } from './audio/capture'
import { isEcho, type TimedText } from './transcription/echo'
import type { DeviceInfo } from './transcription/protocol'
import { rms, Segmenter, SAMPLE_RATE } from './transcription/segmenter'
import { transcriber } from './transcription/transcriber'

/** How long mic utterances wait for overlapping system audio before being saved. */
const ECHO_HOLD_MS = 4000

export type RecordingStatus = 'idle' | 'loading-model' | 'recording' | 'finishing'

/**
 * A recording session for one meeting: captures audio, splits it into utterances, transcribes
 * them and saves the transcript. Exposed as reactive state for the UI.
 */
class Recording {
  status = $state<RecordingStatus>('idle')
  meetingId = $state<string | null>(null)
  error = $state<string | null>(null)
  warnings = $state<string[]>([])
  device = $state<DeviceInfo | null>(null)
  levels = $state<Record<Speaker, number>>({ me: 0, them: 0 })
  /** Model load progress, 0–1. */
  loadProgress = $state(0)
  elapsedMs = $state(0)
  /** Utterances waiting to be transcribed (or checked for echo). */
  pending = $state(0)

  private capture: Capture | undefined
  private segmenters = new Map<Speaker, Segmenter>()
  private offsetMs = 0
  private startedAt = 0
  private timer: ReturnType<typeof setInterval> | undefined
  private segmentListeners = new Set<(segment: TranscriptSegment) => void>()
  private hasSystemAudio = false
  /** Recent system-audio utterances, for spotting mic echoes. */
  private recentThem: TimedText[] = []

  constructor() {
    transcriber.subscribe((message) => {
      if (message.type === 'progress' && message.total) {
        this.loadProgress = message.loaded / message.total
      } else if (message.type === 'result') {
        this.onResult(message)
      } else if (message.type === 'error' && message.id !== undefined) {
        this.pending = Math.max(0, this.pending - 1)
        this.error = message.error
        this.maybeFinish()
      }
    })
  }

  /** Called for every transcript segment saved during recording. */
  onSegment(listener: (segment: TranscriptSegment) => void): () => void {
    this.segmentListeners.add(listener)
    return () => this.segmentListeners.delete(listener)
  }

  /**
   * Loads the transcription model in the background so recording starts instantly. Loading takes
   * a while (mostly WebGPU shader compilation), so it is worth doing before the user asks.
   */
  async preload(settings: Settings): Promise<void> {
    const model = MODEL_CATALOG.find((m) => m.id === settings.transcriptionModelId)
    const installed = (await window.burrow.models.list()).find((m) => m.id === model?.id)?.installed
    if (model && installed)
      await transcriber.load(model, settings.transcriptionDevice).catch(() => undefined)
  }

  async start(meetingId: string, settings: Settings, existing: TranscriptSegment[]): Promise<void> {
    if (this.status !== 'idle') return
    this.meetingId = meetingId
    this.error = null
    this.warnings = []
    // Resuming a meeting: keep timestamps increasing after the existing transcript.
    this.offsetMs = existing.length ? Math.max(...existing.map((s) => s.endMs)) + 1000 : 0

    try {
      const model = MODEL_CATALOG.find((m) => m.id === settings.transcriptionModelId)
      if (!model) throw new Error('Choose a transcription model in Settings')
      const installed = (await window.burrow.models.list()).find(
        (m) => m.id === model.id,
      )?.installed
      if (!installed)
        throw new Error(`${model.name} is not downloaded yet. Open Settings to download it.`)

      this.status = 'loading-model'
      this.loadProgress = 0
      this.device = await transcriber.load(model, settings.transcriptionDevice)
      if (this.device.fallbackReason) {
        this.warnings.push(`Transcribing on the CPU: ${this.device.fallbackReason}`)
      }

      this.capture = await startCapture({
        captureSystemAudio: settings.captureSystemAudio,
        onAudio: (speaker, samples) => this.onAudio(speaker, samples),
      })
      this.warnings.push(...this.capture.warnings)
      for (const speaker of this.capture.speakers) this.segmenters.set(speaker, new Segmenter())
      this.hasSystemAudio = this.capture.speakers.includes('them')
      this.recentThem = []
      this.startedAt = performance.now()
      this.elapsedMs = 0
      this.timer = setInterval(() => (this.elapsedMs = performance.now() - this.startedAt), 500)
      this.status = 'recording'
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err)
      this.cleanup()
      this.status = 'idle'
    }
  }

  stop(): void {
    if (this.status !== 'recording') return
    this.status = 'finishing'
    for (const [speaker, segmenter] of this.segmenters) {
      const last = segmenter.flush()
      if (last) this.enqueue(speaker, last.startMs, last.endMs, last.samples)
    }
    this.cleanup()
    this.maybeFinish()
  }

  private onAudio(speaker: Speaker, samples: Float32Array): void {
    this.levels[speaker] = Math.min(1, rms(samples) * 8)
    for (const u of this.segmenters.get(speaker)?.push(samples) ?? []) {
      this.enqueue(speaker, u.startMs, u.endMs, u.samples)
    }
  }

  private enqueue(speaker: Speaker, startMs: number, endMs: number, samples: Float32Array): void {
    if (samples.length < SAMPLE_RATE / 4) return
    this.pending++
    transcriber.transcribe(speaker, startMs + this.offsetMs, endMs + this.offsetMs, samples)
  }

  private onResult(result: TimedText & { speaker: Speaker }): void {
    const meetingId = this.meetingId
    const done = (): void => {
      this.pending = Math.max(0, this.pending - 1)
      this.maybeFinish()
    }
    if (!result.text || !meetingId) return done()
    const segment = { ...result, meetingId }
    if (result.speaker === 'them') {
      this.recentThem = [...this.recentThem.filter((t) => t.endMs > result.endMs - 30_000), result]
      void this.save(segment)
      return done()
    }
    if (!this.hasSystemAudio) {
      void this.save(segment)
      return done()
    }
    // Give the matching system-audio utterance time to be transcribed before deciding.
    setTimeout(() => {
      if (!isEcho(result, this.recentThem)) void this.save(segment)
      done()
    }, ECHO_HOLD_MS)
  }

  private async save(segment: Omit<TranscriptSegment, 'id'>): Promise<void> {
    const [saved] = await window.burrow.transcript.append([segment])
    for (const listener of this.segmentListeners) listener(saved)
  }

  private maybeFinish(): void {
    if (this.status === 'finishing' && this.pending === 0) {
      this.status = 'idle'
      this.meetingId = null
    }
  }

  private cleanup(): void {
    this.capture?.stop()
    this.capture = undefined
    this.segmenters.clear()
    clearInterval(this.timer)
    this.levels = { me: 0, them: 0 }
  }
}

export const recording = new Recording()
