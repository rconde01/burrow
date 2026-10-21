import { copyFileSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import type { Plugin } from 'vite'

const require = createRequire(import.meta.url)

/**
 * onnxruntime-web fetches its WASM runtime from a CDN by default. Copy the files we use into the
 * renderer's public dir so transcription works fully offline.
 */
function copyOrtWasm(): Plugin {
  const files = ['ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm']
  return {
    name: 'burrow:copy-ort-wasm',
    buildStart() {
      const ortDist = dirname(require.resolve('onnxruntime-web'))
      const target = resolve(import.meta.dirname, 'src/renderer/public/ort')
      mkdirSync(target, { recursive: true })
      for (const file of files) copyFileSync(resolve(ortDist, file), resolve(target, file))
    },
  }
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: {
          index: resolve(import.meta.dirname, 'src/main/index.ts'),
          llm: resolve(import.meta.dirname, 'src/main/llm/worker.ts'),
        },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        // Sandboxed preload scripts must be CommonJS.
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    plugins: [svelte(), copyOrtWasm()],
    worker: { format: 'es' },
    optimizeDeps: { exclude: ['@huggingface/transformers'] },
  },
})
