#!/usr/bin/env node
/**
 * Pins every downloadable component to exact bytes. Writes src/shared/download-manifest.json with,
 * for each component, the URLs to fetch (Hugging Face URLs use a commit hash rather than a branch),
 * their sizes and their hashes.
 *
 * Run after changing MODEL_CATALOG in src/shared/defaults.ts or upgrading node-llama-cpp:
 *   node scripts/pin-downloads.mjs
 */
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

/** Reads MODEL_CATALOG without a TypeScript toolchain: Node strips the types itself. */
async function loadCatalog() {
  const { MODEL_CATALOG } = await import(pathToFileURL(join(root, 'src/shared/defaults.ts')).href)
  return MODEL_CATALOG
}

async function json(url) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${response.status} for ${url}`)
  return response.json()
}

async function sha256OfUrl(url) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${response.status} for ${url}`)
  return createHash('sha256')
    .update(Buffer.from(await response.arrayBuffer()))
    .digest('hex')
}

async function pinHuggingFace(model) {
  const { sha: revision } = await json(
    `https://huggingface.co/api/models/${model.repo}/revision/main`,
  )
  const tree = await json(
    `https://huggingface.co/api/models/${model.repo}/tree/${revision}?recursive=true`,
  )
  const byPath = new Map(tree.map((entry) => [entry.path, entry]))
  const files = []
  for (const path of model.files) {
    const entry = byPath.get(path)
    if (!entry) throw new Error(`${model.repo}@${revision} has no ${path}`)
    const url = `https://huggingface.co/${model.repo}/resolve/${revision}/${path}`
    // Large files are stored in LFS, whose object id is the SHA-256 of the content.
    const sha256 = entry.lfs?.oid ?? (await sha256OfUrl(url))
    files.push({ path, url, size: entry.size, hash: { algorithm: 'sha256', digest: sha256 } })
  }
  return { revision, files }
}

/** node-llama-cpp's CUDA runtime package, at exactly the installed node-llama-cpp version. */
async function pinNpmPackage(model) {
  const pkg = JSON.parse(
    await readFile(join(root, 'node_modules/node-llama-cpp/package.json'), 'utf8'),
  )
  const { dist } = await json(`https://registry.npmjs.org/${model.npmPackage}/${pkg.version}`)
  const [algorithm, base64] = dist.integrity.split('-')
  // The registry omits Content-Length on HEAD, but reports the total in a range response.
  const probe = await fetch(dist.tarball, { headers: { Range: 'bytes=0-0' } })
  await probe.body?.cancel()
  const size = Number(probe.headers.get('content-range')?.split('/')[1])
  if (!size) throw new Error(`Could not determine the size of ${dist.tarball}`)
  return {
    revision: pkg.version,
    files: [
      {
        path: 'package.tgz',
        url: dist.tarball,
        size,
        hash: { algorithm, digest: Buffer.from(base64, 'base64').toString('hex') },
      },
    ],
  }
}

const manifest = {}
for (const model of await loadCatalog()) {
  process.stdout.write(`${model.id}… `)
  manifest[model.id] = model.npmPackage ? await pinNpmPackage(model) : await pinHuggingFace(model)
  console.log(manifest[model.id].revision)
}
await writeFile(
  join(root, 'src/shared/download-manifest.json'),
  JSON.stringify(manifest, null, 2) + '\n',
)
