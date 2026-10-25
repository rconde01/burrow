/**
 * Splits a live 16 kHz mono stream into utterances using a simple energy-based voice activity
 * detector, so each utterance can be transcribed as soon as the speaker pauses.
 */

export const SAMPLE_RATE = 16000

export interface SegmenterOptions {
  /** Analysis frame length. */
  frameMs: number
  /** Silence needed to close an utterance. */
  silenceMs: number
  /** Utterances shorter than this (of actual speech) are dropped as noise. */
  minSpeechMs: number
  /** Utterances are force-split at this length, keeping latency bounded. */
  maxSegmentMs: number
  /** Audio kept from before speech starts, so first syllables are not clipped. */
  preRollMs: number
  /** Speech must be this many times louder than the tracked noise floor. */
  noiseMultiplier: number
  /** Absolute RMS below which audio always counts as silence. */
  minRms: number
}

export const DEFAULT_SEGMENTER_OPTIONS: SegmenterOptions = {
  frameMs: 30,
  silenceMs: 700,
  minSpeechMs: 400,
  maxSegmentMs: 20000,
  preRollMs: 240,
  noiseMultiplier: 3,
  minRms: 0.004,
}

export interface Utterance {
  /** Offset of the first sample from the start of the stream. */
  startMs: number
  endMs: number
  samples: Float32Array
}

export function rms(frame: Float32Array): number {
  let sum = 0
  for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i]
  return Math.sqrt(sum / (frame.length || 1))
}

export class Segmenter {
  private readonly opts: SegmenterOptions
  private readonly frameSize: number
  private pending = new Float32Array(0)
  /** Frames of the utterance in progress, or the pre-roll while idle. */
  private frames: Float32Array[] = []
  private framesSeen = 0
  private speechFrames = 0
  private silentFrames = 0
  private inSpeech = false
  private utteranceStartFrame = 0
  private noiseFloor = 0.002

  constructor(options: Partial<SegmenterOptions> = {}) {
    this.opts = { ...DEFAULT_SEGMENTER_OPTIONS, ...options }
    this.frameSize = Math.round((SAMPLE_RATE * this.opts.frameMs) / 1000)
  }

  /** Feeds audio and returns any utterances that completed. */
  push(samples: Float32Array): Utterance[] {
    const joined = new Float32Array(this.pending.length + samples.length)
    joined.set(this.pending)
    joined.set(samples, this.pending.length)
    const out: Utterance[] = []
    let offset = 0
    for (; offset + this.frameSize <= joined.length; offset += this.frameSize) {
      const done = this.processFrame(joined.slice(offset, offset + this.frameSize))
      if (done) out.push(done)
    }
    this.pending = joined.slice(offset)
    return out
  }

  /**
   * Stream time before which every utterance has been returned: the start of the utterance in
   * progress, or else the audio processed minus the pre-roll a new utterance would include.
   */
  settledMs(): number {
    if (this.inSpeech) return this.utteranceStartFrame * this.opts.frameMs
    return Math.max(0, this.framesSeen * this.opts.frameMs - this.opts.preRollMs)
  }

  /** Ends the stream, returning the utterance in progress if it has enough speech. */
  flush(): Utterance | null {
    const result = this.inSpeech ? this.emit() : null
    this.reset()
    return result
  }

  private processFrame(frame: Float32Array): Utterance | null {
    const level = rms(frame)
    const threshold = Math.max(this.opts.minRms, this.noiseFloor * this.opts.noiseMultiplier)
    const isSpeech = level > threshold
    const frameIndex = this.framesSeen++

    if (!isSpeech) {
      // Track the noise floor quickly downwards and slowly upwards.
      this.noiseFloor =
        level < this.noiseFloor
          ? level * 0.5 + this.noiseFloor * 0.5
          : this.noiseFloor * 0.995 + level * 0.005
    }

    if (!this.inSpeech) {
      this.frames.push(frame)
      const preRollFrames = Math.ceil(this.opts.preRollMs / this.opts.frameMs)
      if (this.frames.length > preRollFrames) this.frames.shift()
      if (isSpeech) {
        this.inSpeech = true
        this.utteranceStartFrame = frameIndex - (this.frames.length - 1)
        this.speechFrames = 1
        this.silentFrames = 0
      }
      return null
    }

    this.frames.push(frame)
    if (isSpeech) {
      this.speechFrames++
      this.silentFrames = 0
    } else {
      this.silentFrames++
    }

    const lengthMs = this.frames.length * this.opts.frameMs
    if (
      this.silentFrames * this.opts.frameMs >= this.opts.silenceMs ||
      lengthMs >= this.opts.maxSegmentMs
    ) {
      const forced = lengthMs >= this.opts.maxSegmentMs && isSpeech
      const result = this.emit()
      this.reset()
      if (forced) {
        // Still talking: carry straight on into the next utterance.
        this.inSpeech = true
        this.utteranceStartFrame = frameIndex + 1
      }
      return result
    }
    return null
  }

  private emit(): Utterance | null {
    // Trim trailing silence, keeping a little tail.
    const tailFrames = Math.min(this.silentFrames, Math.ceil(150 / this.opts.frameMs))
    const keep = this.frames.length - this.silentFrames + tailFrames
    const frames = this.frames.slice(0, keep)
    if (this.speechFrames * this.opts.frameMs < this.opts.minSpeechMs) return null
    const samples = new Float32Array(frames.length * this.frameSize)
    frames.forEach((f, i) => samples.set(f, i * this.frameSize))
    const startMs = this.utteranceStartFrame * this.opts.frameMs
    return { startMs, endMs: startMs + frames.length * this.opts.frameMs, samples }
  }

  private reset(): void {
    this.frames = []
    this.inSpeech = false
    this.speechFrames = 0
    this.silentFrames = 0
  }
}
