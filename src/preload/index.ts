import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { Channels, MODEL_BASE_URL, type BurrowApi } from '../shared/api'

function subscribe<T>(channel: string, listener: (value: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, value: T): void => listener(value)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.off(channel, handler)
}

const api: BurrowApi = {
  platform: process.platform,
  copy: (html, text) => ipcRenderer.invoke(Channels.clipboardWrite, html, text),
  saveMarkdown: (name, markdown) => ipcRenderer.invoke(Channels.saveMarkdown, name, markdown),
  notesFolder: {
    choose: () => ipcRenderer.invoke(Channels.notesFolderChoose),
    status: () => ipcRenderer.invoke(Channels.notesFolderStatus),
  },
  meetings: {
    list: (query) => ipcRenderer.invoke(Channels.meetingsList, query),
    get: (id) => ipcRenderer.invoke(Channels.meetingsGet, id),
    create: (templateId) => ipcRenderer.invoke(Channels.meetingsCreate, templateId),
    update: (id, patch) => ipcRenderer.invoke(Channels.meetingsUpdate, id, patch),
    delete: (id) => ipcRenderer.invoke(Channels.meetingsDelete, id),
    onChanged: (listener) => subscribe(Channels.meetingsChanged, listener),
  },
  transcript: {
    append: (segments) => ipcRenderer.invoke(Channels.transcriptAppend, segments),
    list: (meetingId) => ipcRenderer.invoke(Channels.transcriptList, meetingId),
    replace: (meetingId, fromMs, toMs, segments) =>
      ipcRenderer.invoke(Channels.transcriptReplace, meetingId, fromMs, toMs, segments),
  },
  audio: {
    append: (meetingId, startMs, speaker, pcm) =>
      ipcRenderer.invoke(
        Channels.audioAppend,
        meetingId,
        startMs,
        speaker,
        new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength),
      ),
    sessions: (meetingId) => ipcRenderer.invoke(Channels.audioSessions, meetingId),
    read: async (meetingId, startMs, speaker, from, count) => {
      const bytes: Uint8Array = await ipcRenderer.invoke(
        Channels.audioRead,
        meetingId,
        startMs,
        speaker,
        from,
        count,
      )
      // Copy so the samples are aligned for Int16Array.
      return new Int16Array(bytes.slice().buffer)
    },
    discard: (meetingId, startMs) => ipcRenderer.invoke(Channels.audioDiscard, meetingId, startMs),
  },
  templates: {
    list: () => ipcRenderer.invoke(Channels.templatesList),
  },
  settings: {
    get: () => ipcRenderer.invoke(Channels.settingsGet),
    update: (patch) => ipcRenderer.invoke(Channels.settingsUpdate, patch),
  },
  models: {
    list: () => ipcRenderer.invoke(Channels.modelsList),
    download: (id) => ipcRenderer.invoke(Channels.modelsDownload, id),
    cancelDownload: (id) => ipcRenderer.invoke(Channels.modelsCancel, id),
    importFromFolder: (id) => ipcRenderer.invoke(Channels.modelsImport, id),
    remove: (id) => ipcRenderer.invoke(Channels.modelsRemove, id),
    baseUrl: MODEL_BASE_URL,
    onProgress: (listener) => subscribe(Channels.modelsProgress, listener),
  },
  llm: {
    enhance: (meetingId) => ipcRenderer.invoke(Channels.llmEnhance, meetingId),
    chat: (meetingId, history) => ipcRenderer.invoke(Channels.llmChat, meetingId, history),
    cancel: (requestId) => ipcRenderer.invoke(Channels.llmCancel, requestId),
    status: () => ipcRenderer.invoke(Channels.llmStatus),
    onChunk: (listener) => subscribe(Channels.llmChunk, listener),
  },
}

contextBridge.exposeInMainWorld('burrow', api)
