import { createHash, type Hash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, readFileSync } from 'node:fs'
import { copyFile, mkdir, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { extract } from 'tar'
import { MODEL_CATALOG, type CatalogModel } from '../shared/defaults'
import MANIFEST from '../shared/download-manifest.json' with { type: 'json' }
import type { DownloadProgress, ModelInfo } from '../shared/types'

/** One file of a component, pinned to exact bytes by scripts/pin-downloads.mjs. */
export interface ManifestFile {
  path: string
  url: string
  size: number
  hash: { algorithm: string; digest: string }
}

export type Manifest = Record<string, { revision: string; files: ManifestFile[] }>

type Fetch = (url: string, init?: RequestInit) => Promise<Response>

const PLATFORM = `${process.platform}-${process.arch}`

async function hashFile(path: string, algorithm: string): Promise<string> {
  const hash = createHash(algorithm)
  await pipeline(createReadStream(path), hash)
  return hash.digest('hex')
}

export class ModelManager {
  private downloads = new Map<string, AbortController>()

  constructor(
    readonly modelsDir: string,
    /** Electron's net.fetch in the app, so downloads honour system proxy settings. */
    private fetchImpl: Fetch,
    private manifest: Manifest = MANIFEST,
    private catalog: CatalogModel[] = MODEL_CATALOG,
  ) {}

  find(id: string): CatalogModel {
    const model = this.catalog.find((m) => m.id === id)
    if (!model) throw new Error(`Unknown model: ${id}`)
    return model
  }

  files(model: CatalogModel): ManifestFile[] {
    const entry = this.manifest[model.id]
    if (!entry) throw new Error(`${model.id} is not pinned; run scripts/pin-downloads.mjs`)
    return entry.files
  }

  /** Where a model's files live. Transcription models keep their repo layout for transformers.js. */
  dirFor(model: CatalogModel): string {
    if (model.kind === 'transcription') return join(this.modelsDir, ...model.id.split('/'))
    if (model.kind === 'runtime') return join(this.modelsDir, 'runtime', model.id)
    return join(this.modelsDir, 'llm')
  }

  /** Path to the GGUF file for an LLM. */
  llmPath(id: string): string {
    const model = this.find(id)
    return join(this.dirFor(model), this.files(model)[0].path)
  }

  /** Directory of the unpacked CUDA runtime package for this platform, if installed. */
  cudaRuntimeDir(): string | undefined {
    const runtime = this.available().find((m) => m.kind === 'runtime')
    return runtime && this.isInstalled(runtime) ? join(this.dirFor(runtime), 'package') : undefined
  }

  isInstalled(model: CatalogModel): boolean {
    const dir = this.dirFor(model)
    if (model.kind === 'runtime') {
      // Unpacked packages carry their version, which must match the pinned one.
      const pkg = join(dir, 'package', 'package.json')
      return existsSync(pkg) && this.installedVersion(pkg) === this.manifest[model.id]?.revision
    }
    return this.files(model).every((f) => existsSync(join(dir, f.path)))
  }

  list(): ModelInfo[] {
    return this.available().map((m) => ({
      id: m.id,
      kind: m.kind,
      name: m.name,
      description: m.description,
      sizeBytes: this.files(m).reduce((n, f) => n + f.size, 0),
      installed: this.isInstalled(m),
    }))
  }

  async download(id: string, onProgress: (p: DownloadProgress) => void): Promise<void> {
    if (this.downloads.has(id)) return
    const model = this.find(id)
    const files = this.files(model)
    const controller = new AbortController()
    this.downloads.set(id, controller)
    const dir = this.dirFor(model)
    const totalBytes = files.reduce((n, f) => n + f.size, 0)
    let receivedBytes = 0
    let lastReport = 0
    const report = (extra: Partial<DownloadProgress> = {}): void => {
      const now = Date.now()
      if (!extra.done && now - lastReport < 250) return
      lastReport = now
      onProgress({ modelId: id, receivedBytes, totalBytes, done: false, ...extra })
    }

    try {
      for (const file of files) {
        const target = join(dir, file.path)
        if (existsSync(target) || (model.kind === 'runtime' && this.isInstalled(model))) {
          receivedBytes += file.size
          continue
        }
        await this.downloadFile(file, target, controller.signal, (bytes) => {
          receivedBytes += bytes
          report()
        })
      }
      if (model.kind === 'runtime') await this.unpack(model)
      report({ done: true, receivedBytes: totalBytes })
    } catch (err) {
      report({ done: true, error: controller.signal.aborted ? 'Cancelled' : String(err) })
    } finally {
      this.downloads.delete(id)
    }
  }

  /**
   * Downloads into a .part file, resuming from what an earlier attempt left behind, and only
   * moves it into place once its size and hash match the manifest.
   */
  private async downloadFile(
    file: ManifestFile,
    target: string,
    signal: AbortSignal,
    onBytes: (count: number) => void,
  ): Promise<void> {
    await mkdir(dirname(target), { recursive: true })
    const partial = `${target}.part`
    let offset = existsSync(partial) ? (await stat(partial)).size : 0
    if (offset > file.size) {
      await rm(partial)
      offset = 0
    }

    const hash = createHash(file.hash.algorithm)
    if (offset < file.size) {
      const response = await this.fetchImpl(file.url, {
        signal,
        headers: offset ? { Range: `bytes=${offset}-` } : {},
      })
      if (!response.ok || !response.body) {
        throw new Error(`Download failed (${response.status}) for ${file.path}`)
      }
      // A server that ignores Range sends the whole file again.
      if (offset && response.status !== 206) offset = 0
      if (offset) await this.hashExisting(partial, hash)
      onBytes(offset)
      await pipeline(
        Readable.fromWeb(response.body as never),
        new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            hash.update(chunk)
            onBytes(chunk.length)
            callback(null, chunk)
          },
        }),
        createWriteStream(partial, { flags: offset ? 'a' : 'w' }),
        { signal },
      )
    } else {
      await this.hashExisting(partial, hash)
      onBytes(offset)
    }

    const size = (await stat(partial)).size
    const digest = hash.digest('hex')
    if (size !== file.size || digest !== file.hash.digest) {
      await rm(partial, { force: true })
      throw new Error(`${file.path} is corrupt (checksum mismatch); try downloading again`)
    }
    await rename(partial, target)
  }

  private async hashExisting(path: string, hash: Hash): Promise<void> {
    for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  }

  /** Unpacks a downloaded npm tarball into <dir>/package and deletes the tarball. */
  private async unpack(model: CatalogModel): Promise<void> {
    const dir = this.dirFor(model)
    const tarball = join(dir, this.files(model)[0].path)
    await rm(join(dir, 'package'), { recursive: true, force: true })
    await extract({ file: tarball, cwd: dir })
    await rm(tarball)
  }

  private installedVersion(packageJson: string): string | undefined {
    try {
      return JSON.parse(readFileSync(packageJson, 'utf8')).version
    } catch {
      return undefined
    }
  }

  cancel(id: string): void {
    this.downloads.get(id)?.abort()
  }

  /**
   * Installs a model from files the user downloaded some other way, for machines that cannot
   * reach the internet. Each file is looked up by its path, then by its name (for the CUDA
   * runtime, also by the npm tarball's name), and must match the pinned hash.
   */
  async importFromFolder(id: string, folder: string): Promise<void> {
    const model = this.find(id)
    const dir = this.dirFor(model)
    const sources = this.files(model).map((file) => {
      const candidates = [
        join(folder, file.path),
        join(folder, basename(file.path)),
        join(folder, basename(new URL(file.url).pathname)),
      ]
      const source = candidates.find((c) => existsSync(c))
      if (!source) throw new Error(`Missing ${basename(new URL(file.url).pathname)} in ${folder}`)
      return { file, source }
    })
    for (const { file, source } of sources) {
      const digest = await hashFile(source, file.hash.algorithm)
      if (digest !== file.hash.digest) {
        throw new Error(`${basename(source)} does not match the expected file (checksum mismatch)`)
      }
    }
    for (const { file, source } of sources) {
      const target = join(dir, file.path)
      await mkdir(dirname(target), { recursive: true })
      await copyFile(source, target)
    }
    if (model.kind === 'runtime') await this.unpack(model)
  }

  async remove(id: string): Promise<void> {
    const model = this.find(id)
    const dir = this.dirFor(model)
    if (model.kind === 'runtime') {
      await rm(dir, { recursive: true, force: true })
      return
    }
    await Promise.all(this.files(model).map((f) => rm(join(dir, f.path), { force: true })))
  }

  private available(): CatalogModel[] {
    return this.catalog.filter((m) => !m.platforms || m.platforms.includes(PLATFORM))
  }
}
