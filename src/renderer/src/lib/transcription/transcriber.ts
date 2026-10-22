import type { CatalogModel } from '../../../../shared/defaults'
import type { Settings } from '../../../../shared/types'
import type { DeviceInfo, TranscriberRequest, TranscriberResponse } from './protocol'

type Listener = (message: TranscriberResponse) => void

/** Main-thread handle on the transcription worker. One worker is shared by the whole app. */
class Transcriber {
  private worker: Worker | undefined
  private listeners = new Set<Listener>()
  private loadedKey: string | undefined
  private ready: Promise<DeviceInfo> | undefined
  private nextId = 0
  private requests = new Map<
    number,
    { resolve: (text: string) => void; reject: (err: Error) => void }
  >()

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Loads the model if it is not already loaded with the same settings. */
  load(model: CatalogModel, device: Settings['transcriptionDevice']): Promise<DeviceInfo> {
    const key = `${model.id}|${device}`
    if (this.ready && this.loadedKey === key) return this.ready
    this.loadedKey = key
    const worker = this.ensureWorker()
    this.ready = new Promise<DeviceInfo>((resolve, reject) => {
      const off = this.subscribe((message) => {
        if (message.type === 'ready') {
          off()
          resolve(message.info)
        } else if (message.type === 'error' && message.id === undefined) {
          off()
          this.ready = undefined
          reject(new Error(message.error))
        }
      })
    })
    const request: TranscriberRequest = {
      type: 'init',
      modelId: model.id,
      modelBaseUrl: window.burrow.models.baseUrl,
      device,
      dtype: model.dtype,
      requiresF16: model.requiresF16,
    }
    worker.postMessage(request)
    return this.ready
  }

  /** Transcribes 16 kHz mono audio with the loaded model. Requests run in order. */
  transcribe(samples: Float32Array): Promise<string> {
    const id = this.nextId++
    const request: TranscriberRequest = { type: 'transcribe', id, samples }
    return new Promise((resolve, reject) => {
      this.requests.set(id, { resolve, reject })
      this.ensureWorker().postMessage(request, [samples.buffer])
    })
  }

  private ensureWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(new URL('./transcriber.worker.ts', import.meta.url), {
        type: 'module',
      })
      this.worker.onmessage = (event: MessageEvent<TranscriberResponse>) => {
        const message = event.data
        const request = 'id' in message && message.id !== undefined && this.requests.get(message.id)
        if (request) {
          this.requests.delete(message.id!)
          if (message.type === 'result') request.resolve(message.text)
          else if (message.type === 'error') request.reject(new Error(message.error))
        }
        for (const listener of this.listeners) listener(message)
      }
    }
    return this.worker
  }
}

export const transcriber = new Transcriber()
