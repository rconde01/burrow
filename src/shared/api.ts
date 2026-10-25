import type {
  AudioSession,
  ChatMessage,
  DownloadProgress,
  LlmChunk,
  Meeting,
  MeetingPatch,
  MeetingSummary,
  ModelInfo,
  NewTranscriptSegment,
  Settings,
  Speaker,
  Template,
  TranscriptSegment,
} from './types'

export interface LlmStatusInfo {
  provider: Settings['llmProvider']
  loadedModel?: string
  contextSize: number
  gpu?: string | false
  /** Model layers offloaded to the GPU; the rest run on the CPU. */
  gpuLayers?: number
}

/** The API exposed to the renderer as `window.burrow`. */
export interface BurrowApi {
  platform: string
  /** Writes rich text with a plain-text fallback to the system clipboard. */
  copy(html: string, text: string): Promise<void>
  /** Asks where to save, then writes a Markdown file. Resolves false if cancelled. */
  saveMarkdown(suggestedName: string, markdown: string): Promise<boolean>
  notesFolder: {
    /** Asks for a folder, saves it in settings and writes every meeting there. */
    choose(): Promise<Settings>
    /** The last error writing to the folder, if any. */
    status(): Promise<{ error: string | null }>
  }
  meetings: {
    list(query?: string): Promise<MeetingSummary[]>
    get(id: string): Promise<Meeting | null>
    create(templateId?: string): Promise<Meeting>
    update(id: string, patch: MeetingPatch): Promise<Meeting | null>
    delete(id: string): Promise<void>
    /** Fires with a meeting id when the main process changes a meeting (e.g. after enhancing). */
    onChanged(listener: (meetingId: string) => void): () => void
  }
  transcript: {
    append(segments: NewTranscriptSegment[]): Promise<TranscriptSegment[]>
    list(meetingId: string): Promise<TranscriptSegment[]>
    /** Replaces the segments starting within [fromMs, toMs] with a re-transcription. */
    replace(
      meetingId: string,
      fromMs: number,
      toMs: number,
      segments: NewTranscriptSegment[],
    ): Promise<TranscriptSegment[]>
  }
  /** Meeting audio saved for re-transcription after recording, as 16 kHz 16-bit PCM. */
  audio: {
    append(meetingId: string, startMs: number, speaker: Speaker, pcm: Int16Array): Promise<void>
    sessions(meetingId: string): Promise<AudioSession[]>
    read(
      meetingId: string,
      startMs: number,
      speaker: Speaker,
      from: number,
      count: number,
    ): Promise<Int16Array>
    /** Deletes one session's audio, or all of the meeting's audio. */
    discard(meetingId: string, startMs?: number): Promise<void>
  }
  templates: {
    list(): Promise<Template[]>
  }
  settings: {
    get(): Promise<Settings>
    update(patch: Partial<Settings>): Promise<Settings>
  }
  models: {
    list(): Promise<ModelInfo[]>
    download(id: string): Promise<void>
    cancelDownload(id: string): Promise<void>
    /** Opens a folder picker and imports the model's files from it. Resolves false if cancelled. */
    importFromFolder(id: string): Promise<boolean>
    remove(id: string): Promise<void>
    /** URL prefix transformers.js loads local models from. */
    baseUrl: string
    onProgress(listener: (progress: DownloadProgress) => void): () => void
  }
  llm: {
    /** Generates enhanced notes. The result is also saved to the meeting when it completes. */
    enhance(meetingId: string): Promise<string>
    chat(meetingId: string, history: ChatMessage[]): Promise<string>
    cancel(requestId: string): Promise<void>
    status(): Promise<LlmStatusInfo>
    onChunk(listener: (chunk: LlmChunk) => void): () => void
  }
}

/** IPC channel names, shared by main and preload. */
export const Channels = {
  meetingsList: 'meetings:list',
  meetingsGet: 'meetings:get',
  meetingsCreate: 'meetings:create',
  meetingsUpdate: 'meetings:update',
  meetingsDelete: 'meetings:delete',
  meetingsChanged: 'meetings:changed',
  transcriptAppend: 'transcript:append',
  transcriptList: 'transcript:list',
  transcriptReplace: 'transcript:replace',
  audioAppend: 'audio:append',
  audioSessions: 'audio:sessions',
  audioRead: 'audio:read',
  audioDiscard: 'audio:discard',
  templatesList: 'templates:list',
  settingsGet: 'settings:get',
  settingsUpdate: 'settings:update',
  modelsList: 'models:list',
  modelsDownload: 'models:download',
  modelsCancel: 'models:cancel',
  modelsImport: 'models:import',
  modelsRemove: 'models:remove',
  modelsProgress: 'models:progress',
  llmEnhance: 'llm:enhance',
  llmChat: 'llm:chat',
  llmCancel: 'llm:cancel',
  llmStatus: 'llm:status',
  llmChunk: 'llm:chunk',
  clipboardWrite: 'clipboard:write',
  saveMarkdown: 'file:save-markdown',
  notesFolderChoose: 'notes-folder:choose',
  notesFolderStatus: 'notes-folder:status',
} as const

export const MODEL_PROTOCOL = 'burrow-model'
export const MODEL_BASE_URL = `${MODEL_PROTOCOL}://models/`
