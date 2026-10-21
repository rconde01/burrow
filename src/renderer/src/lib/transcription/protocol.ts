import type { Speaker } from '../../../../shared/types'

export type TranscriberRequest =
  | {
      type: 'init'
      modelId: string
      modelBaseUrl: string
      ortBaseUrl: string
      device: 'auto' | 'webgpu' | 'wasm'
      dtype?: Record<string, string>
      requiresF16?: boolean
    }
  | {
      type: 'transcribe'
      id: number
      speaker: Speaker
      startMs: number
      endMs: number
      samples: Float32Array
    }

export interface DeviceInfo {
  device: 'webgpu' | 'wasm'
  /** Adapter description, e.g. "nvidia / ampere". */
  adapter?: string
  fallbackReason?: string
}

export type TranscriberResponse =
  | { type: 'progress'; file: string; loaded: number; total: number }
  | { type: 'ready'; info: DeviceInfo }
  | { type: 'result'; id: number; speaker: Speaker; startMs: number; endMs: number; text: string }
  | { type: 'error'; id?: number; error: string }
