import type { ChatMessage } from '../../shared/types'

/** Messages from the main process to the LLM utility process. */
export type WorkerRequest =
  /** gpuLayers caps GPU offload (0 = CPU only); omitted lets node-llama-cpp decide. */
  | { type: 'load'; modelPath: string; gpuLayers?: number }
  | {
      type: 'generate'
      requestId: string
      system: string
      messages: ChatMessage[]
      maxTokens?: number
    }
  | { type: 'cancel'; requestId: string }

/** Messages from the LLM utility process back to the main process. */
export type WorkerResponse =
  | {
      type: 'loaded'
      modelPath: string
      contextSize: number
      gpu: string | false
      gpuLayers: number
    }
  | { type: 'chunk'; requestId: string; text: string }
  | { type: 'done'; requestId: string }
  /** outOfMemory: failed before producing output, so it is safe to retry with less on the GPU. */
  | { type: 'error'; requestId?: string; error: string; outOfMemory?: boolean }
