import { createWriteStream, existsSync } from 'node:fs'
import { copyFile, mkdir, rename, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { net } from 'electron'
import { MODEL_CATALOG, type CatalogModel } from '../shared/defaults'
import type { DownloadProgress, ModelInfo } from '../shared/types'

export class ModelManager {
  private downloads = new Map<string, AbortController>()

  constructor(readonly modelsDir: string) {}

  find(id: string): CatalogModel {
    const model = MODEL_CATALOG.find((m) => m.id === id)
    if (!model) throw new Error(`Unknown model: ${id}`)
    return model
  }

  /** Where a model's files live. Transcription models keep their repo layout for transformers.js. */
  dirFor(model: CatalogModel): string {
    return model.kind === 'transcription'
      ? join(this.modelsDir, ...model.id.split('/'))
      : join(this.modelsDir, 'llm')
  }

  /** Path to the GGUF file for an LLM. */
  llmPath(id: string): string {
    const model = this.find(id)
    return join(this.dirFor(model), model.files[0])
  }

  isInstalled(model: CatalogModel): boolean {
    const dir = this.dirFor(model)
    return model.files.every((f) => existsSync(join(dir, f)))
  }

  list(): ModelInfo[] {
    return MODEL_CATALOG.map((m) => ({
      id: m.id,
      kind: m.kind,
      name: m.name,
      description: m.description,
      sizeBytes: m.sizeBytes,
      installed: this.isInstalled(m),
    }))
  }

  async download(id: string, onProgress: (p: DownloadProgress) => void): Promise<void> {
    if (this.downloads.has(id)) return
    const model = this.find(id)
    const controller = new AbortController()
    this.downloads.set(id, controller)
    const dir = this.dirFor(model)
    let receivedBytes = 0
    let totalBytes = model.sizeBytes
    let lastReport = 0
    const report = (extra: Partial<DownloadProgress> = {}): void => {
      const now = Date.now()
      if (!extra.done && now - lastReport < 250) return
      lastReport = now
      onProgress({ modelId: id, receivedBytes, totalBytes, done: false, ...extra })
    }

    try {
      for (const file of model.files) {
        const target = join(dir, file)
        if (existsSync(target)) continue
        await mkdir(dirname(target), { recursive: true })
        const url = `https://huggingface.co/${model.repo}/resolve/main/${file}`
        // net.fetch goes through Chromium's network stack, so it honours system proxy settings.
        const response = await net.fetch(url, { signal: controller.signal })
        if (!response.ok || !response.body) {
          throw new Error(`Download failed (${response.status}) for ${file}`)
        }
        const length = Number(response.headers.get('content-length') ?? 0)
        if (model.files.length === 1 && length) totalBytes = length
        const counter = new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            receivedBytes += chunk.length
            report()
            callback(null, chunk)
          },
        })
        const partial = `${target}.part`
        await pipeline(
          Readable.fromWeb(response.body as never),
          counter,
          createWriteStream(partial),
          { signal: controller.signal },
        )
        await rename(partial, target)
      }
      report({ done: true, receivedBytes: totalBytes })
    } catch (err) {
      report({ done: true, error: controller.signal.aborted ? 'Cancelled' : String(err) })
    } finally {
      this.downloads.delete(id)
    }
  }

  cancel(id: string): void {
    this.downloads.get(id)?.abort()
  }

  /**
   * Installs a model from files the user downloaded some other way, for machines that cannot
   * reach Hugging Face. Each file is looked up by its repo-relative path, then by its name.
   */
  async importFromFolder(id: string, folder: string): Promise<void> {
    const model = this.find(id)
    const dir = this.dirFor(model)
    const sources = model.files.map((file) => {
      const candidates = [join(folder, file), join(folder, basename(file))]
      const source = candidates.find((c) => existsSync(c))
      if (!source) throw new Error(`Missing ${file} in ${folder}`)
      return { file, source }
    })
    for (const { file, source } of sources) {
      const target = join(dir, file)
      await mkdir(dirname(target), { recursive: true })
      await copyFile(source, target)
    }
  }

  async remove(id: string): Promise<void> {
    const model = this.find(id)
    const dir = this.dirFor(model)
    await Promise.all(model.files.map((f) => rm(join(dir, f), { force: true })))
  }
}
