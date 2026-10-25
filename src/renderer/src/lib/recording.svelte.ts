import { MODEL_CATALOG, type CatalogModel } from '../../../shared/defaults'
import type {
  AudioSession,
  NewTranscriptSegment,
  Settings,
  Speaker,
  TranscriptSegment,
} from '../../../shared/types'
import { startCapture, type Capture } from './audio/capture'
import { floatToPcm16, pcm16ToFloat } from './audio/pcm16'
import { ECHO_TIME_SLACK_MS, isEcho, type TimedText } from './transcription/echo'
import type { DeviceInfo } from './transcription/protocol'
import { rms, Segmenter, SAMPLE_RATE } from './transcription/segmenter'
import { transcriber } from './transcription/transcriber'

/** Longest a mic utterance waits for overlapping system audio to be transcribed. */
const ECHO_MAX_WAIT_MS = 30_000
/** Saved audio is sent to the main process in chunks of about this many samples. */
const AUDIO_FLUSH_SAMPLES = SAMPLE_RATE
/** Saved audio is read back in chunks of this many samples when re-transcribing. */
const REFINE_READ_SAMPLES = SAMPLE_RATE * 30
/** Utterances shorter than this are not worth transcribing. */
const MIN_UTTERANCE_SAMPLES = SAMPLE_RATE / 4

export type RecordingStatus = 'idle' | 'loading-model' | 'recording' | 'finishing' | 'refining'

async function installedModel(id: string): Promise<CatalogModel | undefined> {
  const model = MODEL_CATALOG.find((m) => m.id === id && m.kind === 'transcription')
  const installed = (await window.burrow.models.list()).find((m) => m.id === id)?.installed
  return installed ? model : undefined
}

/**
 * A recording session for one meeting: captures audio, splits it into utterances, transcribes
 * them and saves the transcript. When a refine model is set, the audio is also saved and
 * re-transcribed with that model after recording stops. Exposed as reactive state for the UI.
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
  /** While refining: the model in use, and how much of the audio is done (0–1). */
  refineModel = $state<string | null>(null)
  refineProgress = $state(0)

  private settings: Settings | undefined
  private capture: Capture | undefined
  private segmenters = new Map<Speaker, Segmenter>()
  private offsetMs = 0
  private startedAt = 0
  private timer: ReturnType<typeof setInterval> | undefined
  private segmentListeners = new Set<(segment: TranscriptSegment) => void>()
  private replacedListeners = new Set<(meetingId: string) => void>()
  private hasSystemAudio = false
  /** Recent system-audio utterances, for spotting mic echoes. */
  private recentThem: TimedText[] = []
  /** Settles once every system-audio utterance queued so far has been transcribed. */
  private themTranscribed: Promise<unknown> = Promise.resolve()
  /** Whether this session's audio is being saved for refining. */
  private savingAudio = false
  private audioChunks = new Map<Speaker, Float32Array[]>()
  private audioWrites: Promise<unknown> = Promise.resolve()
  /** Live transcript saves in flight, which refining must not overtake. */
  private saves: Promise<unknown> = Promise.resolve()
  private refining: Promise<void> | undefined
  private cancelRefine = false

  constructor() {
    transcriber.subscribe((message) => {
      if (message.type === 'progress' && message.total) {
        this.loadProgress = message.loaded / message.total
      }
    })
  }

  /** Called for every transcript segment saved during recording. */
  onSegment(listener: (segment: TranscriptSegment) => void): () => void {
    this.segmentListeners.add(listener)
    return () => this.segmentListeners.delete(listener)
  }

  /** Called when refining replaces part of a meeting's transcript. */
  onTranscriptReplaced(listener: (meetingId: string) => void): () => void {
    this.replacedListeners.add(listener)
    return () => this.replacedListeners.delete(listener)
  }

  /**
   * Loads the transcription model in the background so recording starts instantly. Loading takes
   * a while (mostly WebGPU shader compilation), so it is worth doing before the user asks.
   */
  async preload(settings: Settings): Promise<void> {
    const model = await installedModel(settings.transcriptionModelId)
    if (model) await transcriber.load(model, settings.transcriptionDevice).catch(() => undefined)
  }

  async start(meetingId: string, settings: Settings, existing: TranscriptSegment[]): Promise<void> {
    // A new recording matters more than improving an old one; its audio stays for later.
    if (this.status === 'refining') await this.stopRefining()
    if (this.status !== 'idle') return
    this.meetingId = meetingId
    this.settings = settings
    this.error = null
    this.warnings = []
    // Resuming a meeting: keep timestamps increasing after the existing transcript.
    this.offsetMs = existing.length ? Math.max(...existing.map((s) => s.endMs)) + 1000 : 0

    try {
      const model = MODEL_CATALOG.find((m) => m.id === settings.transcriptionModelId)
      if (!model) throw new Error('Choose a transcription model in Settings')
      if (!(await installedModel(model.id)))
        throw new Error(`${model.name} is not downloaded yet. Open Settings to download it.`)
      const refineId = settings.refineTranscriptionModelId
      this.savingAudio = !!refineId && refineId !== model.id && !!(await installedModel(refineId))
      if (refineId && !this.savingAudio && refineId !== model.id) {
        this.warnings.push('The model for improving the transcript is not downloaded yet.')
      }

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
      this.meetingId = null
    }
  }

  stop(): void {
    if (this.status !== 'recording') return
    this.status = 'finishing'
    for (const [speaker, segmenter] of this.segmenters) {
      const last = segmenter.flush()
      if (last) this.enqueue(speaker, last.startMs, last.endMs, last.samples)
    }
    for (const speaker of this.audioChunks.keys()) this.flushAudio(speaker)
    this.cleanup()
    this.maybeFinish()
  }

  /**
   * Re-transcribes a meeting's saved audio with the refine model (or the live model if none is
   * set), replaces the live transcript with the result and deletes the audio.
   */
  async refine(meetingId: string, settings: Settings): Promise<void> {
    if (this.status !== 'idle' && !(this.status === 'finishing' && this.meetingId === meetingId))
      return
    this.status = 'refining'
    this.meetingId = meetingId
    this.error = null
    this.cancelRefine = false
    this.refineProgress = 0
    this.refining = this.runRefine(meetingId, settings)
    await this.refining
  }

  /** Stops refining. The audio is kept, so it can be refined later. */
  async stopRefining(): Promise<void> {
    this.cancelRefine = true
    await this.refining
  }

  private async runRefine(meetingId: string, settings: Settings): Promise<void> {
    try {
      const id = settings.refineTranscriptionModelId || settings.transcriptionModelId
      const model = await installedModel(id)
      if (!model) throw new Error('Download a transcription model in Settings first.')
      this.refineModel = model.name
      await Promise.all([this.audioWrites, this.saves])
      const sessions = await window.burrow.audio.sessions(meetingId)
      if (!sessions.length) return
      this.loadProgress = 0
      await transcriber.load(model, settings.transcriptionDevice)

      const total = sessions.flatMap((s) => s.tracks).reduce((n, t) => n + t.samples, 0)
      let done = 0
      for (const session of sessions) {
        const segments = await this.transcribeSession(session, (samples) => {
          done += samples
          this.refineProgress = total ? done / total : 1
        })
        if (!segments) return
        const durationMs = (Math.max(...session.tracks.map((t) => t.samples)) / SAMPLE_RATE) * 1000
        await window.burrow.transcript.replace(
          meetingId,
          session.startMs,
          session.startMs + durationMs,
          segments,
        )
        await window.burrow.audio.discard(meetingId, session.startMs)
        for (const listener of this.replacedListeners) listener(meetingId)
      }
    } catch (err) {
      this.error = `Could not improve the transcript: ${err instanceof Error ? err.message : String(err)}`
    } finally {
      this.status = 'idle'
      this.meetingId = null
      this.refineModel = null
      this.refining = undefined
      // Swap the live model back in for the next recording.
      void this.preload(settings)
    }
  }

  /** Transcribes one session's saved audio. Resolves null if refining was stopped. */
  private async transcribeSession(
    session: AudioSession,
    onProgress: (samples: number) => void,
  ): Promise<NewTranscriptSegment[] | null> {
    const results: Record<Speaker, TimedText[]> = { me: [], them: [] }
    for (const track of session.tracks) {
      // Whisper reads 30 s windows, so longer utterances than live mode give it more context.
      const segmenter = new Segmenter({ maxSegmentMs: 28_000 })
      const transcribe = async (utterance: ReturnType<Segmenter['flush']>): Promise<void> => {
        if (!utterance || utterance.samples.length < MIN_UTTERANCE_SAMPLES) return
        const text = await transcriber.transcribe(utterance.samples)
        if (text) results[track.speaker].push({ ...utterance, text })
      }
      for (let from = 0; from < track.samples; from += REFINE_READ_SAMPLES) {
        const pcm = await window.burrow.audio.read(
          session.meetingId,
          session.startMs,
          track.speaker,
          from,
          REFINE_READ_SAMPLES,
        )
        for (const utterance of segmenter.push(pcm16ToFloat(pcm))) {
          await transcribe(utterance)
          if (this.cancelRefine) return null
        }
        onProgress(pcm.length)
      }
      await transcribe(segmenter.flush())
    }
    const hasThem = session.tracks.some((t) => t.speaker === 'them')
    const me = hasThem ? results.me.filter((r) => !isEcho(r, results.them)) : results.me
    const toSegment =
      (speaker: Speaker) =>
      (r: TimedText): NewTranscriptSegment => ({
        meetingId: session.meetingId,
        speaker,
        startMs: session.startMs + r.startMs,
        endMs: session.startMs + r.endMs,
        text: r.text,
      })
    return [...results.them.map(toSegment('them')), ...me.map(toSegment('me'))]
  }

  private onAudio(speaker: Speaker, samples: Float32Array): void {
    this.levels[speaker] = Math.min(1, rms(samples) * 8)
    if (this.savingAudio) {
      const chunks = this.audioChunks.get(speaker) ?? []
      chunks.push(samples.slice())
      this.audioChunks.set(speaker, chunks)
      if (chunks.reduce((n, c) => n + c.length, 0) >= AUDIO_FLUSH_SAMPLES) this.flushAudio(speaker)
    }
    for (const u of this.segmenters.get(speaker)?.push(samples) ?? []) {
      this.enqueue(speaker, u.startMs, u.endMs, u.samples)
    }
  }

  private flushAudio(speaker: Speaker): void {
    const chunks = this.audioChunks.get(speaker)
    if (!chunks?.length || !this.meetingId) return
    this.audioChunks.set(speaker, [])
    const write = window.burrow.audio.append(
      this.meetingId,
      this.offsetMs,
      speaker,
      floatToPcm16(chunks),
    )
    this.audioWrites = Promise.all([this.audioWrites, write]).catch((err) => {
      this.error = `Could not save audio: ${err instanceof Error ? err.message : String(err)}`
    })
  }

  private enqueue(speaker: Speaker, startMs: number, endMs: number, samples: Float32Array): void {
    if (samples.length < MIN_UTTERANCE_SAMPLES) return
    this.pending++
    const timed = { startMs: startMs + this.offsetMs, endMs: endMs + this.offsetMs }
    const handled = transcriber.transcribe(samples).then(
      (text) => this.onResult({ ...timed, speaker, text }),
      (err) => {
        this.pending = Math.max(0, this.pending - 1)
        this.error = err instanceof Error ? err.message : String(err)
        this.maybeFinish()
      },
    )
    if (speaker === 'them') this.themTranscribed = Promise.all([this.themTranscribed, handled])
  }

  /**
   * Resolves once every system-audio utterance that could overlap a mic utterance ending at
   * `endMs` has been transcribed, so echo checks do not depend on how far behind transcription is.
   */
  private async systemAudioCaughtUp(endMs: number): Promise<void> {
    const until = endMs - this.offsetMs + ECHO_TIME_SLACK_MS
    const deadline = performance.now() + ECHO_MAX_WAIT_MS
    await new Promise<void>((resolve) => {
      const check = (): void => {
        // After stopping, the segmenters are gone and their last utterances are queued.
        const segmenter = this.segmenters.get('them')
        if (!segmenter || segmenter.settledMs() >= until || performance.now() > deadline) resolve()
        else setTimeout(check, 200)
      }
      check()
    })
    await this.themTranscribed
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
      this.save(segment)
      return done()
    }
    if (!this.hasSystemAudio) {
      this.save(segment)
      return done()
    }
    void this.systemAudioCaughtUp(result.endMs).then(() => {
      if (!isEcho(result, this.recentThem)) this.save(segment)
      done()
    })
  }

  private save(segment: Omit<TranscriptSegment, 'id'>): void {
    const saving = window.burrow.transcript.append([segment]).then(([saved]) => {
      for (const listener of this.segmentListeners) listener(saved)
    })
    this.saves = Promise.all([this.saves, saving]).catch(() => undefined)
  }

  private maybeFinish(): void {
    if (this.status !== 'finishing' || this.pending !== 0) return
    if (this.savingAudio && this.meetingId && this.settings) {
      void this.refine(this.meetingId, this.settings)
    } else {
      this.status = 'idle'
      this.meetingId = null
    }
  }

  private cleanup(): void {
    this.capture?.stop()
    this.capture = undefined
    this.segmenters.clear()
    this.audioChunks.clear()
    clearInterval(this.timer)
    this.levels = { me: 0, them: 0 }
  }
}

export const recording = new Recording()
