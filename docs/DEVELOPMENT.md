# Development

## Prerequisites

- Node.js 22.12+ (24 recommended)
- pnpm 10 (`corepack enable`, or `corepack pnpm …` if you cannot write to the Node install dir)

No C/C++ toolchain is needed: `node-llama-cpp` ships prebuilt binaries, and storage uses the
`node:sqlite` module built into Electron.

## Scripts

| Command          | What it does                                            |
| ---------------- | ------------------------------------------------------- |
| `pnpm dev`       | Run the app with hot reload                             |
| `pnpm build`     | Build main, preload and renderer into `out/`            |
| `pnpm package`   | Build installers with electron-builder into `release/`  |
| `pnpm typecheck` | `tsc` for main/preload, `svelte-check` for the renderer |
| `pnpm lint`      | ESLint                                                  |
| `pnpm format`    | Prettier (write); `format:check` to verify              |
| `pnpm test:unit` | Playwright-runner unit tests for pure logic             |
| `pnpm test:e2e`  | Builds, then drives the Electron app with Playwright    |
| `pnpm test`      | Both test projects (run `pnpm build` first)             |

## Layout

```
src/
  main/            Electron main process
    index.ts       app setup, GPU switches, model protocol, media capture handlers
    ipc.ts         IPC handlers
    db.ts          SQLite store + FTS5 search
    models.ts      model catalog download / import
    prompts.ts     prompt construction for enhance / chat / titles
    llm/           LLM service and its utility-process worker (node-llama-cpp)
  preload/         contextBridge API (window.burrow)
  shared/          types, IPC contract, defaults (models, templates, settings)
  renderer/        Svelte 5 UI
    src/lib/audio/          mic + system audio capture, PCM AudioWorklet
    src/lib/transcription/  VAD segmenter, Whisper worker (transformers.js)
    src/lib/recording.svelte.ts  recording session state
tests/
  unit/            pure-logic tests (run under Node)
  e2e/             Electron tests
```

## Notes and gotchas

- **Test isolation**: set `BURROW_USER_DATA` to point the app at a throwaway profile. The e2e
  tests do this.
- **ONNX Runtime WASM** files are copied into `src/renderer/public/ort/` at build time, because
  onnxruntime-web would otherwise fetch them from a CDN.
- **Models** are stored in `<userData>/models` and served to the renderer through the
  `burrow-model://` protocol. `transformers.js` has remote loading disabled.
- **GPU selection**: main sets Chromium's `force_high_performance_gpu` switch, and the
  transcription worker requests its WebGPU adapter with `powerPreference: 'high-performance'`,
  so laptops with integrated + discrete GPUs use the discrete one. node-llama-cpp picks its own
  backend (Metal → CUDA → Vulkan → CPU).
- **pnpm**: `.npmrc` uses `node-linker=hoisted`, which electron-builder needs to package
  dependencies. Packages allowed to run install scripts are listed under
  `pnpm.onlyBuiltDependencies`.
