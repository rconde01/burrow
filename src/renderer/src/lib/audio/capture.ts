import type { Speaker } from '../../../../shared/types'
import { SAMPLE_RATE } from '../transcription/segmenter'
import workletUrl from './pcm.worklet.ts?worker&url'

export interface CaptureOptions {
  captureSystemAudio: boolean
  onAudio: (speaker: Speaker, samples: Float32Array) => void
}

export interface Capture {
  /** Problems that did not stop recording, e.g. system audio being unavailable. */
  warnings: string[]
  speakers: Speaker[]
  stop(): void
}

async function getSystemAudio(): Promise<MediaStream> {
  // The main process answers this with the system audio loopback and no picker. Chromium
  // requires a video track to be requested, so drop it straight away.
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: true,
    // System audio is already clean; voice processing only degrades it.
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  })
  for (const track of stream.getVideoTracks()) {
    track.stop()
    stream.removeTrack(track)
  }
  if (!stream.getAudioTracks().length) throw new Error('No system audio track')
  return stream
}

export async function startCapture(options: CaptureOptions): Promise<Capture> {
  const warnings: string[] = []
  const streams: { speaker: Speaker; stream: MediaStream }[] = []

  const mic = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
    },
  })
  streams.push({ speaker: 'me', stream: mic })

  if (options.captureSystemAudio) {
    try {
      streams.push({ speaker: 'them', stream: await getSystemAudio() })
    } catch (err) {
      warnings.push(
        `System audio is unavailable (${err instanceof Error ? err.message : String(err)}). ` +
          'Only your microphone is being transcribed.',
      )
    }
  }

  const context = new AudioContext({ sampleRate: SAMPLE_RATE })
  await context.audioWorklet.addModule(workletUrl)
  const nodes: AudioNode[] = []
  for (const { speaker, stream } of streams) {
    const source = context.createMediaStreamSource(stream)
    const worklet = new AudioWorkletNode(context, 'pcm-capture', { numberOfOutputs: 1 })
    worklet.port.onmessage = (event: MessageEvent<Float32Array>) =>
      options.onAudio(speaker, event.data)
    source.connect(worklet)
    // The worklet writes no output; connecting it keeps the graph pulling audio through it.
    worklet.connect(context.destination)
    nodes.push(source, worklet)
  }

  return {
    warnings,
    speakers: streams.map((s) => s.speaker),
    stop() {
      for (const node of nodes) node.disconnect()
      for (const { stream } of streams) for (const track of stream.getTracks()) track.stop()
      void context.close()
    },
  }
}
