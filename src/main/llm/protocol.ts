import type { ChatMessage } from '../../shared/types'

/** Messages from the main process to the LLM utility process. */
export type WorkerRequest =
  | { type: 'load'; modelPath: string }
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
  | { type: 'loaded'; modelPath: string; contextSize: number; gpu: string | false }
  | { type: 'chunk'; requestId: string; text: string }
  | { type: 'done'; requestId: string }
  | { type: 'error'; requestId?: string; error: string }
