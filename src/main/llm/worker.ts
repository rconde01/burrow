/**
 * Electron utility process that runs llama.cpp through node-llama-cpp. Keeping inference out of
 * the main process stops long generations from stalling the UI's IPC.
 *
 * node-llama-cpp picks the best prebuilt backend for the machine: Metal on Apple Silicon, CUDA on
 * NVIDIA (when the CUDA runtime is available), Vulkan on AMD / Intel / NVIDIA, otherwise CPU.
 */
import { registerHooks } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  getLlama,
  LlamaChatSession,
  type ChatHistoryItem,
  type Llama,
  type LlamaContext,
  type LlamaModel,
} from 'node-llama-cpp'
import type { WorkerRequest, WorkerResponse } from './protocol'

const port = process.parentPort

/**
 * The CUDA runtime package (@node-llama-cpp/<platform>-cuda-ext) is not shipped with the app: the
 * user can download it from Settings. node-llama-cpp imports it by name, so point that import at
 * the downloaded copy.
 */
const cudaRuntimeDir = process.env.BURROW_CUDA_RUNTIME_DIR
if (cudaRuntimeDir) {
  const entry = pathToFileURL(join(cudaRuntimeDir, 'dist', 'index.js')).href
  registerHooks({
    resolve(specifier, context, nextResolve) {
      return /^@node-llama-cpp\/[\w-]+-cuda-ext$/.test(specifier)
        ? { url: entry, shortCircuit: true }
        : nextResolve(specifier, context)
    },
  })
}

/**
 * node-llama-cpp only tries CUDA by itself when it finds the CUDA Toolkit. With the downloaded
 * runtime, ask for CUDA explicitly and fall back to automatic detection if there is no NVIDIA GPU.
 */
async function createLlama(cpuOnly: boolean): Promise<Llama> {
  if (cpuOnly) return getLlama({ gpu: false })
  if (cudaRuntimeDir) {
    try {
      return await getLlama({ gpu: 'cuda' })
    } catch {
      // Not an NVIDIA machine, or CUDA failed to initialise.
    }
  }
  return getLlama()
}

let llama: Llama | undefined
let model: LlamaModel | undefined
let context: LlamaContext | undefined
let loadedPath: string | undefined

const controllers = new Map<string, AbortController>()
/** Generations share one context sequence, so they run one at a time. */
let queue: Promise<void> = Promise.resolve()

function send(message: WorkerResponse): void {
  port.postMessage(message)
}

/**
 * Loads a model. gpuLayers limits how much of it is offloaded to the GPU (0 = CPU only); by
 * default node-llama-cpp offloads as much as it estimates will fit.
 */
async function load(modelPath: string, gpuLayers?: number): Promise<void> {
  if (loadedPath !== modelPath || !context) {
    await context?.dispose()
    await model?.dispose()
    llama ??= await createLlama(gpuLayers === 0)
    model = await llama.loadModel({ modelPath, gpuLayers })
    // Enough for about an hour of transcript, while letting node-llama-cpp shrink it to fit memory.
    // Larger contexts mostly waste memory, which integrated GPUs share with the rest of the system.
    context = await model.createContext({ contextSize: { min: 4096, max: 16384 } })
    loadedPath = modelPath
  }
  send({
    type: 'loaded',
    modelPath,
    contextSize: context.contextSize,
    gpu: llama!.gpu,
    gpuLayers: model!.gpuLayers,
  })
}

function isOutOfMemory(err: unknown): boolean {
  return /OutOfDeviceMemory|OutOfHostMemory|out of memory|cudaMalloc/i.test(String(err))
}

async function generate(request: Extract<WorkerRequest, { type: 'generate' }>): Promise<void> {
  let produced = false
  try {
    await generateOnce(request, () => (produced = true))
  } catch (err) {
    // A GPU that ran out of memory can be left unusable, so the main process restarts this
    // process with less offloaded to the GPU. That is only safe before any output was streamed.
    if (!produced && isOutOfMemory(err)) {
      send({ type: 'error', requestId: request.requestId, error: String(err), outOfMemory: true })
      return
    }
    throw err
  }
  send({ type: 'done', requestId: request.requestId })
}

async function generateOnce(
  request: Extract<WorkerRequest, { type: 'generate' }>,
  onProduced: () => void,
): Promise<void> {
  const { requestId, system, messages, maxTokens } = request
  if (!context) throw new Error('No model loaded')
  const controller = controllers.get(requestId)!
  const sequence = context.getSequence()
  const session = new LlamaChatSession({ contextSequence: sequence })
  try {
    const history: ChatHistoryItem[] = [{ type: 'system', text: system }]
    for (const m of messages.slice(0, -1)) {
      history.push(
        m.role === 'user'
          ? { type: 'user', text: m.content }
          : { type: 'model', response: [m.content] },
      )
    }
    session.setChatHistory(history)
    const last = messages.at(-1)
    await session.prompt(last?.content ?? '', {
      maxTokens,
      signal: controller.signal,
      stopOnAbortSignal: true,
      onTextChunk: (text) => {
        onProduced()
        send({ type: 'chunk', requestId, text })
      },
    })
  } finally {
    session.dispose()
    sequence.dispose()
  }
}

port.on('message', (event) => {
  const request = event.data as WorkerRequest
  switch (request.type) {
    case 'load':
      queue = queue
        .then(() => load(request.modelPath, request.gpuLayers))
        .catch((err) => send({ type: 'error', error: String(err) }))
      break
    case 'generate':
      controllers.set(request.requestId, new AbortController())
      queue = queue
        .then(() => generate(request))
        .catch((err) => send({ type: 'error', requestId: request.requestId, error: String(err) }))
        .finally(() => controllers.delete(request.requestId))
      break
    case 'cancel':
      controllers.get(request.requestId)?.abort()
      break
  }
})
