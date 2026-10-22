export type Speaker = 'me' | 'them'

export interface TranscriptSegment {
  id: number
  meetingId: string
  speaker: Speaker
  /** Milliseconds since the meeting recording started. */
  startMs: number
  endMs: number
  text: string
}

export type NewTranscriptSegment = Omit<TranscriptSegment, 'id'>

export interface Meeting {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  /** The user's own notes, as TipTap HTML. */
  notes: string
  /** LLM-enhanced notes, as HTML rendered from the model's Markdown. Null until generated. */
  enhancedNotes: string | null
  templateId: string
}

export interface MeetingSummary {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  /** Highlighted search match, when the list came from a search. */
  snippet?: string
}

export type MeetingPatch = Partial<
  Pick<Meeting, 'title' | 'notes' | 'enhancedNotes' | 'templateId'>
>

export interface Template {
  id: string
  name: string
  /** Instructions describing the structure the enhanced notes should follow. */
  instructions: string
}

export type LlmProvider = 'local' | 'openai-compatible'

export interface Settings {
  transcriptionModelId: string
  /** Preferred device for transcription. 'auto' uses WebGPU when available. */
  transcriptionDevice: 'auto' | 'webgpu' | 'wasm'
  llmProvider: LlmProvider
  localLlmModelId: string
  /** OpenAI-compatible endpoint, e.g. Ollama at http://localhost:11434/v1. */
  openAiBaseUrl: string
  openAiModel: string
  captureSystemAudio: boolean
  /** User-defined templates, shown after the built-in ones. */
  customTemplates: Template[]
}

/** 'runtime' is a support library rather than a model, e.g. the CUDA runtime. */
export type ModelKind = 'transcription' | 'llm' | 'runtime'

export interface ModelInfo {
  id: string
  kind: ModelKind
  name: string
  description: string
  sizeBytes: number
  installed: boolean
}

export interface DownloadProgress {
  modelId: string
  receivedBytes: number
  totalBytes: number
  done: boolean
  error?: string
}

export interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
}

/** Streamed LLM output, keyed by the request id returned from enhance/chat. */
export interface LlmChunk {
  requestId: string
  text?: string
  done?: boolean
  error?: string
}
