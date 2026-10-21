/// <reference lib="webworker" />
/**
 * Runs Whisper with transformers.js. Uses WebGPU on the high-performance adapter when available
 * and falls back to WASM on the CPU.
 */
import {
  env,
  pipeline,
  type AutomaticSpeechRecognitionPipeline,
  type ProgressInfo,
} from '@huggingface/transformers'
// Bundled locally: onnxruntime-web would otherwise fetch its runtime from a CDN.
import ortMjsUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url'
import ortWasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url'
import { describeAdapter, requestHighPerformanceDevice } from '../gpu'
import { cleanTranscript } from './clean'
import type { DeviceInfo, TranscriberRequest, TranscriberResponse } from './protocol'

let transcriber: AutomaticSpeechRecognitionPipeline | undefined
let queue: Promise<void> = Promise.resolve()

function send(message: TranscriberResponse): void {
  self.postMessage(message)
}

async function init(request: Extract<TranscriberRequest, { type: 'init' }>): Promise<void> {
  // Models come only from the local model store, never from the network.
  env.allowRemoteModels = false
  env.allowLocalModels = true
  env.localModelPath = request.modelBaseUrl
  env.useBrowserCache = false
  const onnx = env.backends.onnx
  if (onnx.wasm) {
    onnx.wasm.wasmPaths = {
      mjs: new URL(ortMjsUrl, self.location.href).href,
      wasm: new URL(ortWasmUrl, self.location.href).href,
    }
  }

  let info: DeviceInfo = { device: 'wasm' }
  if (request.device !== 'wasm') {
    const gpu = await requestHighPerformanceDevice(request.requiresF16 ? ['shader-f16'] : [])
    if ('device' in gpu) {
      if (onnx.webgpu) onnx.webgpu.device = gpu.device
      info = { device: 'webgpu', adapter: describeAdapter(gpu.adapter) }
    } else {
      info = { device: 'wasm', fallbackReason: gpu.error }
    }
  }
  if (info.device === 'wasm' && request.requiresF16) {
    throw new Error(
      `This model needs a GPU with fp16 support (${info.fallbackReason ?? 'WebGPU disabled'})`,
    )
  }

  transcriber?.dispose()
  transcriber = await pipeline('automatic-speech-recognition', request.modelId, {
    device: info.device,
    dtype: request.dtype as never,
    progress_callback: (p: ProgressInfo) => {
      if (p.status === 'progress')
        send({ type: 'progress', file: p.file, loaded: p.loaded, total: p.total })
    },
  })
  send({ type: 'ready', info })
}

async function transcribe(
  request: Extract<TranscriberRequest, { type: 'transcribe' }>,
): Promise<void> {
  if (!transcriber) throw new Error('Transcriber not initialised')
  const output = await transcriber(request.samples)
  const text = cleanTranscript((Array.isArray(output) ? output[0] : output).text)
  const { id, speaker, startMs, endMs } = request
  send({ type: 'result', id, speaker, startMs, endMs, text })
}

self.onmessage = (event: MessageEvent<TranscriberRequest>) => {
  const request = event.data
  const run = request.type === 'init' ? () => init(request) : () => transcribe(request)
  const id = request.type === 'transcribe' ? request.id : undefined
  queue = queue
    .then(run)
    .catch((err) => send({ type: 'error', id, error: String(err?.message ?? err) }))
}
