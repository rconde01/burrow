import { writeFile } from 'node:fs/promises'
import {
  BrowserWindow,
  clipboard,
  ClipboardItem,
  dialog,
  ipcMain,
  type WebContents,
} from 'electron'
import { Channels } from '../shared/api'
import { TEMPLATES } from '../shared/defaults'
import { tidyMarkdown } from '../shared/markdown'
import type {
  ChatMessage,
  LlmChunk,
  MeetingPatch,
  NewTranscriptSegment,
  Settings,
  Speaker,
  Template,
} from '../shared/types'
import type { AudioStore } from './audio'
import type { Store } from './db'
import type { NotesFolder } from './notes-folder'
import type { LlmService } from './llm'
import type { ModelManager } from './models'
import { buildChatPrompt, buildEnhancePrompt, buildTitlePrompt } from './prompts'

interface Services {
  store: Store
  audio: AudioStore
  notesFolder: NotesFolder
  models: ModelManager
  llm: LlmService
}

function broadcast(channel: string, value: unknown): void {
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send(channel, value)
}

function sendChunk(sender: WebContents, chunk: LlmChunk): void {
  if (!sender.isDestroyed()) sender.send(Channels.llmChunk, chunk)
}

function allTemplates(settings: Settings): Template[] {
  return [...TEMPLATES, ...settings.customTemplates]
}

function template(settings: Settings, id: string): Template {
  return allTemplates(settings).find((t) => t.id === id) ?? TEMPLATES[0]
}

export function registerIpc({ store, audio, notesFolder, models, llm }: Services): void {
  ipcMain.handle(Channels.meetingsList, (_e, query?: string) => store.listMeetings(query))
  ipcMain.handle(Channels.meetingsGet, (_e, id: string) => store.getMeeting(id))
  ipcMain.handle(Channels.meetingsCreate, (_e, templateId?: string) =>
    store.createMeeting(templateId ?? TEMPLATES[0].id),
  )
  ipcMain.handle(Channels.meetingsUpdate, (_e, id: string, patch: MeetingPatch) =>
    store.updateMeeting(id, patch),
  )
  ipcMain.handle(Channels.meetingsDelete, async (_e, id: string) => {
    await notesFolder.remove(id)
    store.deleteMeeting(id)
    audio.discard(id)
  })

  ipcMain.handle(Channels.transcriptAppend, (_e, segments: NewTranscriptSegment[]) =>
    store.appendTranscript(segments),
  )
  ipcMain.handle(Channels.transcriptList, (_e, meetingId: string) =>
    store.listTranscript(meetingId),
  )
  ipcMain.handle(
    Channels.transcriptReplace,
    (_e, meetingId: string, fromMs: number, toMs: number, segments: NewTranscriptSegment[]) =>
      store.replaceTranscript(meetingId, fromMs, toMs, segments),
  )

  ipcMain.handle(
    Channels.audioAppend,
    (_e, meetingId: string, startMs: number, speaker: Speaker, pcm: Uint8Array) =>
      audio.append(meetingId, startMs, speaker, pcm),
  )
  ipcMain.handle(Channels.audioSessions, (_e, meetingId: string) => audio.sessions(meetingId))
  ipcMain.handle(
    Channels.audioRead,
    (_e, meetingId: string, startMs: number, speaker: Speaker, from: number, count: number) =>
      audio.read(meetingId, startMs, speaker, from, count),
  )
  ipcMain.handle(Channels.audioDiscard, (_e, meetingId: string, startMs?: number) =>
    audio.discard(meetingId, startMs),
  )

  ipcMain.handle(Channels.templatesList, () => allTemplates(store.getSettings()))
  ipcMain.handle(Channels.saveMarkdown, async (event, name: string, markdown: string) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    const options = {
      // Characters that are not allowed in file names on Windows.
      defaultPath: name.replace(/[<>:"/\\|?*]/g, '-'),
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    }
    const result = window
      ? await dialog.showSaveDialog(window, options)
      : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return false
    await writeFile(result.filePath, markdown, 'utf8')
    return true
  })
  ipcMain.handle(Channels.clipboardWrite, (_e, html: string, text: string) =>
    clipboard.write([new ClipboardItem({ 'text/html': html, 'text/plain': text })]),
  )

  ipcMain.handle(Channels.settingsGet, () => store.getSettings())
  ipcMain.handle(Channels.settingsUpdate, (_e, patch: Partial<Settings>) => {
    const settings = store.updateSettings(patch)
    if ('notesFolder' in patch || 'notesFolderTranscript' in patch) void notesFolder.syncAll()
    return settings
  })
  ipcMain.handle(Channels.notesFolderChoose, async (event) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    const options = {
      title: 'Choose a folder for your meeting notes',
      properties: ['openDirectory' as const, 'createDirectory' as const],
    }
    const result = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths[0]) return store.getSettings()
    const settings = store.updateSettings({ notesFolder: result.filePaths[0] })
    await notesFolder.syncAll()
    return settings
  })
  ipcMain.handle(Channels.notesFolderStatus, () => ({ error: notesFolder.lastError }))

  // The LLM process picks up the CUDA runtime when it starts, so restart it after changes.
  const afterChange = (id: string): void => {
    if (models.find(id).kind === 'runtime') llm.reload()
  }

  ipcMain.handle(Channels.modelsList, () => models.list())
  ipcMain.handle(Channels.modelsDownload, async (_e, id: string) => {
    await models.download(id, (progress) => broadcast(Channels.modelsProgress, progress))
    afterChange(id)
  })
  ipcMain.handle(Channels.modelsCancel, (_e, id: string) => models.cancel(id))
  ipcMain.handle(Channels.modelsRemove, async (_e, id: string) => {
    await models.remove(id)
    afterChange(id)
  })
  ipcMain.handle(Channels.modelsImport, async (event, id: string) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    const options = {
      title: `Choose the folder containing the ${models.find(id).name} files`,
      properties: ['openDirectory' as const],
    }
    const result = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths[0]) return false
    await models.importFromFolder(id, result.filePaths[0])
    afterChange(id)
    return true
  })

  ipcMain.handle(Channels.llmStatus, () => llm.getStatus())
  ipcMain.handle(Channels.llmCancel, (_e, requestId: string) => llm.cancel(requestId))

  ipcMain.handle(Channels.llmEnhance, async (event, meetingId: string) => {
    const meeting = store.getMeeting(meetingId)
    if (!meeting) throw new Error('Meeting not found')
    const prompt = buildEnhancePrompt(
      meeting,
      store.listTranscript(meetingId),
      template(store.getSettings(), meeting.templateId),
      await llm.contextTokens(),
    )
    let text = ''
    const requestId = llm.stream(prompt, (chunk) => {
      if (chunk.text) text += chunk.text
      if (chunk.done && !chunk.error && text.trim()) {
        const updated = store.updateMeeting(meetingId, { enhancedNotes: tidyMarkdown(text) })
        broadcast(Channels.meetingsChanged, meetingId)
        if (updated && !updated.title.trim()) {
          // Name untitled meetings once their notes exist.
          llm
            .complete(buildTitlePrompt(text), 24)
            .then((title) => {
              store.updateMeeting(meetingId, { title: title.trim().replace(/^["']|["'.]$/g, '') })
              broadcast(Channels.meetingsChanged, meetingId)
            })
            .catch(() => undefined)
        }
      }
      sendChunk(event.sender, chunk)
    })
    return requestId
  })

  ipcMain.handle(Channels.llmChat, async (event, meetingId: string, history: ChatMessage[]) => {
    const meeting = store.getMeeting(meetingId)
    if (!meeting) throw new Error('Meeting not found')
    const prompt = buildChatPrompt(
      meeting,
      store.listTranscript(meetingId),
      history,
      await llm.contextTokens(),
    )
    return llm.stream(prompt, (chunk) => sendChunk(event.sender, chunk))
  })
}
