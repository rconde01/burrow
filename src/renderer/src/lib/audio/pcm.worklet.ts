/**
 * AudioWorklet that forwards mono PCM to the main thread in ~100 ms chunks. Runs at the
 * AudioContext's sample rate (16 kHz), so the browser does the resampling.
 */

declare const sampleRate: number
declare function registerProcessor(name: string, ctor: unknown): void
declare class AudioWorkletProcessor {
  readonly port: MessagePort
}

class PcmCapture extends AudioWorkletProcessor {
  private buffer = new Float32Array(Math.round(sampleRate / 10))
  private filled = 0

  process(inputs: Float32Array[][]): boolean {
    const channels = inputs[0]
    if (!channels?.length) return true
    const length = channels[0].length
    for (let i = 0; i < length; i++) {
      // Downmix to mono.
      let sum = 0
      for (const channel of channels) sum += channel[i]
      this.buffer[this.filled++] = sum / channels.length
      if (this.filled === this.buffer.length) {
        this.port.postMessage(this.buffer, [this.buffer.buffer])
        this.buffer = new Float32Array(this.buffer.length)
        this.filled = 0
      }
    }
    return true
  }
}

registerProcessor('pcm-capture', PcmCapture)
