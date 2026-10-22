import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { utilityProcess, type UtilityProcess } from 'electron'
import type { LlmStatusInfo as LlmStatus } from '../../shared/api'
import type { LlmChunk, Settings } from '../../shared/types'
import type { ModelManager } from '../models'
import type { Prompt } from '../prompts'
import type { WorkerRequest, WorkerResponse } from './protocol'

type ChunkHandler = (chunk: LlmChunk) => void

/** Context size assumed for OpenAI-compatible servers, which do not report it. */
const REMOTE_CONTEXT_TOKENS = 16384

export class LlmService {
  private worker: UtilityProcess | undefined
  private handlers = new Map<string, ChunkHandler>()
  private remote = new Map<string, AbortController>()
  private loaded: Promise<{ contextSize: number }> | undefined
  private status: LlmStatus
  /** Local generations not finished yet, kept so they can be retried after a restart. */
  private inflight = new Map<string, Extract<WorkerRequest, { type: 'generate' }>>()
  /** Set after the GPU runs out of memory: the most layers to offload for this session. */
  private gpuLayersCap: number | undefined
  private restarting = false
  private reloadWhenIdle = false

  constructor(
    private models: ModelManager,
    private getSettings: () => Settings,
  ) {
    this.status = { provider: getSettings().llmProvider, contextSize: REMOTE_CONTEXT_TOKENS }
  }

  getStatus(): LlmStatus {
    return { ...this.status, provider: this.getSettings().llmProvider }
  }

  /** Context window in tokens for the active provider, loading the local model if needed. */
  async contextTokens(): Promise<number> {
    if (this.getSettings().llmProvider !== 'local') return REMOTE_CONTEXT_TOKENS
    await this.ensureLocalModel()
    // Read from status: the worker may have shrunk the context since it loaded.
    return this.status.contextSize
  }

  /** Streams a completion. Returns a request id for cancel(); chunks arrive via onChunk. */
  stream(prompt: Prompt, onChunk: ChunkHandler, maxTokens?: number): string {
    const requestId = randomUUID()
    const settings = this.getSettings()
    if (settings.llmProvider === 'local') {
      const request = {
        type: 'generate' as const,
        requestId,
        system: prompt.system,
        messages: prompt.messages,
        maxTokens,
      }
      this.handlers.set(requestId, onChunk)
      this.inflight.set(requestId, request)
      this.ensureLocalModel()
        .then(() => this.post(request))
        .catch((err) => this.finish(requestId, { error: String(err) }))
    } else {
      void this.streamRemote(requestId, settings, prompt, onChunk, maxTokens)
    }
    return requestId
  }

  /** Runs a completion to the end and returns its text. */
  complete(prompt: Prompt, maxTokens?: number): Promise<string> {
    return new Promise((resolve, reject) => {
      let text = ''
      this.stream(
        prompt,
        (chunk) => {
          if (chunk.text) text += chunk.text
          if (chunk.error) reject(new Error(chunk.error))
          else if (chunk.done) resolve(text)
        },
        maxTokens,
      )
    })
  }

  cancel(requestId: string): void {
    this.remote.get(requestId)?.abort()
    if (this.handlers.has(requestId)) this.post({ type: 'cancel', requestId })
  }

  dispose(): void {
    this.worker?.kill()
    this.worker = undefined
  }

  /**
   * Starts a fresh LLM process for the next request, e.g. after the CUDA runtime was installed or
   * removed. Waits for running generations to finish first.
   */
  reload(): void {
    if (this.handlers.size) {
      this.reloadWhenIdle = true
      return
    }
    this.reloadWhenIdle = false
    this.dispose()
    this.loaded = undefined
    this.status.loadedModel = undefined
    this.gpuLayersCap = undefined
  }

  private ensureLocalModel(): Promise<{ contextSize: number }> {
    const modelId = this.getSettings().localLlmModelId
    const modelPath = this.models.llmPath(modelId)
    if (this.loaded && this.status.loadedModel === modelId) return this.loaded
    if (!this.models.isInstalled(this.models.find(modelId))) {
      return Promise.reject(
        new Error(
          'The selected language model is not downloaded yet. Open Settings to download it.',
        ),
      )
    }
    this.status.loadedModel = modelId
    this.loaded = new Promise((resolve, reject) => {
      const worker = this.ensureWorker()
      const onMessage = (message: WorkerResponse): void => {
        if (message.type === 'loaded' && message.modelPath === modelPath) {
          worker.off('message', onMessage)
          this.status.contextSize = message.contextSize
          this.status.gpu = message.gpu
          this.status.gpuLayers = message.gpuLayers
          resolve({ contextSize: message.contextSize })
        } else if (message.type === 'error' && !message.requestId) {
          worker.off('message', onMessage)
          this.loaded = undefined
          this.status.loadedModel = undefined
          reject(new Error(message.error))
        }
      }
      worker.on('message', onMessage)
      this.post({ type: 'load', modelPath, gpuLayers: this.gpuLayersCap })
    })
    return this.loaded
  }

  private ensureWorker(): UtilityProcess {
    if (this.worker) return this.worker
    const cudaRuntimeDir = this.models.cudaRuntimeDir()
    const worker = utilityProcess.fork(join(import.meta.dirname, 'llm.js'), [], {
      serviceName: 'Burrow LLM',
      env: {
        ...process.env,
        ...(cudaRuntimeDir ? { BURROW_CUDA_RUNTIME_DIR: cudaRuntimeDir } : {}),
      },
    })
    worker.on('message', (message: WorkerResponse) => {
      if (message.type === 'chunk')
        this.handlers.get(message.requestId)?.({ requestId: message.requestId, text: message.text })
      else if (message.type === 'done') this.finish(message.requestId, {})
      else if (message.type === 'error' && message.requestId) {
        if (message.outOfMemory) this.retryWithLessGpu(message.requestId, message.error)
        else this.finish(message.requestId, { error: message.error })
      }
    })
    worker.on('exit', () => {
      // Ignore processes we replaced on purpose.
      if (this.worker !== worker) return
      for (const requestId of this.handlers.keys())
        this.finish(requestId, { error: 'Language model process exited' })
      this.worker = undefined
      this.loaded = undefined
      this.status.loadedModel = undefined
    })
    this.worker = worker
    return worker
  }

  /**
   * Out of GPU memory, which happens on integrated GPUs whose memory is shared with the rest of
   * the system. A GPU in that state can stay unusable, so restart the LLM process with half as
   * many layers offloaded (eventually none, i.e. CPU only) and resend unfinished requests.
   */
  private retryWithLessGpu(requestId: string, error: string): void {
    if (this.restarting) return
    const current = this.status.gpuLayers ?? 0
    if (current === 0) {
      this.finish(requestId, { error })
      return
    }
    this.restarting = true
    this.gpuLayersCap = Math.floor(current / 2)
    const old = this.worker
    this.worker = undefined
    this.loaded = undefined
    this.status.loadedModel = undefined
    old?.kill()
    this.ensureLocalModel()
      .then(() => {
        for (const request of this.inflight.values()) this.post(request)
      })
      .then(() => (this.restarting = false))
      .catch((err) => {
        this.restarting = false
        // Loading can fail for the same reason, so keep stepping down until CPU only.
        const next = [...this.inflight.keys()][0]
        if (next && this.gpuLayersCap) {
          this.status.gpuLayers = this.gpuLayersCap
          this.retryWithLessGpu(next, String(err))
        } else {
          for (const id of [...this.inflight.keys()]) this.finish(id, { error: String(err) })
        }
      })
  }

  private post(message: WorkerRequest): void {
    this.ensureWorker().postMessage(message)
  }

  private finish(requestId: string, result: { error?: string }): void {
    const handler = this.handlers.get(requestId)
    this.handlers.delete(requestId)
    this.inflight.delete(requestId)
    if (this.reloadWhenIdle && !this.handlers.size) this.reload()
    handler?.({ requestId, done: true, ...result })
  }

  /** Streams from an OpenAI-compatible server such as Ollama or LM Studio. */
  private async streamRemote(
    requestId: string,
    settings: Settings,
    prompt: Prompt,
    onChunk: ChunkHandler,
    maxTokens?: number,
  ): Promise<void> {
    const controller = new AbortController()
    this.remote.set(requestId, controller)
    try {
      const response = await fetch(
        `${settings.openAiBaseUrl.replace(/\/$/, '')}/chat/completions`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            model: settings.openAiModel,
            stream: true,
            max_tokens: maxTokens,
            messages: [{ role: 'system', content: prompt.system }, ...prompt.messages],
          }),
        },
      )
      if (!response.ok || !response.body) throw new Error(`Server returned ${response.status}`)
      const decoder = new TextDecoder()
      let buffer = ''
      for await (const bytes of response.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(bytes, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const line of lines) {
          const data = line.replace(/^data:\s*/, '').trim()
          if (!data || data === '[DONE]') continue
          const text = JSON.parse(data).choices?.[0]?.delta?.content
          if (text) onChunk({ requestId, text })
        }
      }
      onChunk({ requestId, done: true })
    } catch (err) {
      onChunk({ requestId, done: true, error: controller.signal.aborted ? undefined : String(err) })
    } finally {
      this.remote.delete(requestId)
    }
  }
}
