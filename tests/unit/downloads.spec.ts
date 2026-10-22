import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { create } from 'tar'
import { ModelManager, type Manifest } from '../../src/main/models'
import { MODEL_CATALOG, type CatalogModel } from '../../src/shared/defaults'
import MANIFEST from '../../src/shared/download-manifest.json' with { type: 'json' }
import type { DownloadProgress } from '../../src/shared/types'

const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex')

interface Served {
  body: Buffer
  /** Ignore Range headers, like some proxies do. */
  ignoreRange?: boolean
  /** Stall after this many bytes, so a download can be cancelled midway. */
  stallAfter?: number
}

let dir: string
let server: Server
let base: string
let files: Record<string, Served>
let rangeRequests: string[]

test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'burrow-dl-'))
  files = {}
  rangeRequests = []
  server = createServer((req, res) => {
    const served = files[req.url ?? '']
    if (!served) return void res.writeHead(404).end()
    const range = req.headers.range
    if (range) rangeRequests.push(range)
    let { body } = served
    if (range && !served.ignoreRange) {
      const start = Number(/bytes=(\d+)-/.exec(range)![1])
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${body.length - 1}/${body.length}`,
        'Content-Length': body.length - start,
      })
      body = body.subarray(start)
    } else {
      res.writeHead(200, { 'Content-Length': body.length })
    }
    if (served.stallAfter !== undefined) {
      res.write(body.subarray(0, served.stallAfter))
      return // never finishes
    }
    res.end(body)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

test.afterEach(async () => {
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  rmSync(dir, { recursive: true, force: true })
})

function setup(
  model: CatalogModel,
  served: Record<string, Buffer>,
  hashes: Record<string, string> = {},
): { manager: ModelManager; manifest: Manifest } {
  const manifest: Manifest = {
    [model.id]: {
      revision: '1.0.0',
      files: Object.entries(served).map(([path, body]) => {
        files[`/${path}`] ??= { body }
        return {
          path,
          url: `${base}/${path}`,
          size: body.length,
          hash: { algorithm: 'sha256', digest: hashes[path] ?? sha256(body) },
        }
      }),
    },
  }
  const manager = new ModelManager(join(dir, 'models'), fetch, manifest, [model])
  return { manager, manifest }
}

const LLM: CatalogModel = { id: 'test-llm', kind: 'llm', name: 'Test', description: '' }

async function download(manager: ModelManager, id: string): Promise<DownloadProgress> {
  let last: DownloadProgress | undefined
  await manager.download(id, (p) => (last = p))
  return last!
}

test('downloads, verifies and reports completion', async () => {
  const body = randomBytes(300_000)
  const { manager } = setup(LLM, { 'model.gguf': body })
  expect(manager.list()[0]).toMatchObject({ installed: false, sizeBytes: body.length })

  const result = await download(manager, LLM.id)
  expect(result).toMatchObject({ done: true, receivedBytes: body.length })
  expect(result.error).toBeUndefined()
  expect(readFileSync(manager.llmPath(LLM.id))).toEqual(body)
  expect(manager.list()[0].installed).toBe(true)
})

test('resumes a partial download with a Range request', async () => {
  const body = randomBytes(300_000)
  const { manager } = setup(LLM, { 'model.gguf': body })
  mkdirSync(join(dir, 'models', 'llm'), { recursive: true })
  writeFileSync(join(dir, 'models', 'llm', 'model.gguf.part'), body.subarray(0, 120_000))

  const result = await download(manager, LLM.id)
  expect(result.error).toBeUndefined()
  expect(rangeRequests).toEqual(['bytes=120000-'])
  expect(readFileSync(manager.llmPath(LLM.id))).toEqual(body)
})

test('starts over when the server ignores Range', async () => {
  const body = randomBytes(200_000)
  const { manager } = setup(LLM, { 'model.gguf': body })
  files['/model.gguf'].ignoreRange = true
  mkdirSync(join(dir, 'models', 'llm'), { recursive: true })
  writeFileSync(join(dir, 'models', 'llm', 'model.gguf.part'), body.subarray(0, 50_000))

  const result = await download(manager, LLM.id)
  expect(result.error).toBeUndefined()
  expect(readFileSync(manager.llmPath(LLM.id))).toEqual(body)
})

test('rejects a file whose checksum does not match, leaving nothing behind', async () => {
  const body = randomBytes(10_000)
  const { manager } = setup(LLM, { 'model.gguf': body }, { 'model.gguf': '0'.repeat(64) })

  const result = await download(manager, LLM.id)
  expect(result.error).toMatch(/checksum mismatch/)
  expect(existsSync(manager.llmPath(LLM.id))).toBe(false)
  expect(existsSync(`${manager.llmPath(LLM.id)}.part`)).toBe(false)
  expect(manager.list()[0].installed).toBe(false)
})

test('a cancelled download keeps its progress and can be resumed', async () => {
  const body = randomBytes(400_000)
  const { manager } = setup(LLM, { 'model.gguf': body })
  files['/model.gguf'].stallAfter = 150_000

  const pending = download(manager, LLM.id)
  const partial = `${manager.llmPath(LLM.id)}.part`
  await expect.poll(() => existsSync(partial) && readFileSync(partial).length).toBe(150_000)
  manager.cancel(LLM.id)
  expect((await pending).error).toBe('Cancelled')

  delete files['/model.gguf'].stallAfter
  const result = await download(manager, LLM.id)
  expect(result.error).toBeUndefined()
  expect(rangeRequests).toEqual(['bytes=150000-'])
  expect(readFileSync(manager.llmPath(LLM.id))).toEqual(body)
})

test('downloads and unpacks a runtime package', async () => {
  const RUNTIME: CatalogModel = {
    id: 'cuda-runtime-test',
    kind: 'runtime',
    name: 'Runtime',
    description: '',
    npmPackage: '@test/runtime',
  }
  const src = join(dir, 'src')
  mkdirSync(join(src, 'package', 'bins'), { recursive: true })
  writeFileSync(join(src, 'package', 'package.json'), JSON.stringify({ version: '1.0.0' }))
  writeFileSync(join(src, 'package', 'bins', 'lib.dll'), randomBytes(1000))
  const tarball = join(dir, 'runtime.tgz')
  await create({ gzip: true, file: tarball, cwd: src }, ['package'])

  const { manager } = setup(RUNTIME, { 'package.tgz': readFileSync(tarball) })
  expect(manager.cudaRuntimeDir()).toBeUndefined()
  const result = await download(manager, RUNTIME.id)
  expect(result.error).toBeUndefined()
  expect(manager.list()[0].installed).toBe(true)
  expect(existsSync(join(manager.cudaRuntimeDir()!, 'bins', 'lib.dll'))).toBe(true)
  // The tarball is removed once unpacked.
  expect(existsSync(join(manager.dirFor(RUNTIME), 'package.tgz'))).toBe(false)
})

test('imports verified files from a folder and rejects altered ones', async () => {
  const body = randomBytes(5000)
  const { manager } = setup(LLM, { 'model.gguf': body })
  const folder = join(dir, 'usb')
  mkdirSync(folder)

  writeFileSync(join(folder, 'model.gguf'), Buffer.concat([body, Buffer.from('x')]))
  await expect(manager.importFromFolder(LLM.id, folder)).rejects.toThrow(/checksum mismatch/)
  expect(manager.list()[0].installed).toBe(false)

  writeFileSync(join(folder, 'model.gguf'), body)
  await manager.importFromFolder(LLM.id, folder)
  expect(manager.list()[0].installed).toBe(true)
})

test('every catalog entry is pinned, and the CUDA runtime matches node-llama-cpp', () => {
  const manifest = MANIFEST as Manifest
  for (const model of MODEL_CATALOG) {
    expect(manifest[model.id], model.id).toBeDefined()
    for (const file of manifest[model.id].files) {
      expect(file.size, `${model.id}/${file.path}`).toBeGreaterThan(0)
      if (model.repo) expect(file.url).toContain(`/resolve/${manifest[model.id].revision}/`)
    }
  }
  const llamaVersion = JSON.parse(
    readFileSync(join('node_modules', 'node-llama-cpp', 'package.json'), 'utf8'),
  ).version
  for (const model of MODEL_CATALOG.filter((m) => m.npmPackage)) {
    expect(manifest[model.id].revision, `re-run scripts/pin-downloads.mjs`).toBe(llamaVersion)
  }
})
