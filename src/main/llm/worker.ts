/**
 * Electron utility process that runs llama.cpp through node-llama-cpp. Keeping inference out of
 * the main process stops long generations from stalling the UI's IPC.
 *
 * node-llama-cpp picks the best prebuilt backend for the machine: Metal on Apple Silicon, CUDA on
 * NVIDIA (when the CUDA runtime is available), Vulkan on AMD / Intel / NVIDIA, otherwise CPU.
 */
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

async function load(modelPath: string): Promise<void> {
  if (loadedPath === modelPath && context) {
    send({ type: 'loaded', modelPath, contextSize: context.contextSize, gpu: llama!.gpu })
    return
  }
  await context?.dispose()
  await model?.dispose()
  llama ??= await getLlama()
  model = await llama.loadModel({ modelPath })
  // Big enough for an hour-long transcript, while letting node-llama-cpp shrink it to fit memory.
  context = await model.createContext({ contextSize: { min: 4096, max: 32768 } })
  loadedPath = modelPath
  send({ type: 'loaded', modelPath, contextSize: context.contextSize, gpu: llama.gpu })
}

async function generate(request: Extract<WorkerRequest, { type: 'generate' }>): Promise<void> {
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
      onTextChunk: (text) => send({ type: 'chunk', requestId, text }),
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
        .then(() => load(request.modelPath))
        .catch((err) => send({ type: 'error', error: String(err) }))
      break
    case 'generate':
      controllers.set(request.requestId, new AbortController())
      queue = queue
        .then(() => generate(request))
        .then(() => send({ type: 'done', requestId: request.requestId }))
        .catch((err) => send({ type: 'error', requestId: request.requestId, error: String(err) }))
        .finally(() => controllers.delete(request.requestId))
      break
    case 'cancel':
      controllers.get(request.requestId)?.abort()
      break
  }
})
