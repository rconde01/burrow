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
  tests do this, with `BURROW_MODELS_DIR` pointing at your real models so model-backed tests run
  (they skip themselves when a model is missing).
- **Testing an installer build**: `pnpm package`, then run the e2e tests with
  `BURROW_EXECUTABLE=release/win-unpacked/Burrow.exe` (or the macOS/Linux equivalent).
- **Downloads are pinned**: `src/shared/download-manifest.json` lists every downloadable file with
  an exact URL (Hugging Face commit, npm version), size and hash. Downloads resume with Range
  requests and are only moved into place when the hash matches; imported files are checked too.
  After changing `MODEL_CATALOG` or upgrading node-llama-cpp, run
  `node scripts/pin-downloads.mjs` (a unit test fails if the CUDA runtime version drifts).
- **CUDA runtime**: node-llama-cpp's `*-cuda-ext` package (~370 MB) is not shipped in the installer.
  Settings offers it as a download. The LLM process redirects node-llama-cpp's import of it to the
  downloaded copy with a `module.registerHooks` resolve hook and then asks for CUDA explicitly,
  since node-llama-cpp only tries CUDA by itself when the CUDA Toolkit is installed.
- **Network tests**: `BURROW_E2E_NETWORK=1 pnpm test:e2e` also runs tests that download from the
  internet (currently the CUDA runtime).
- **System audio tests**: `BURROW_E2E_SYSTEM_AUDIO=1 pnpm test:e2e` plays speech through the
  default output device (audibly) to test loopback capture and echo filtering. The microphone is
  faked by patching `getUserMedia`, because `--use-fake-device-for-media-stream` would also
  replace system audio with the fake file.
- **Avoid continuous animations while recording**: an element that animates every frame (e.g. a
  smooth opacity pulse) makes Chromium composite constantly, which slowed WebGPU transcription
  about 9x on a Radeon 780M. Use stepped animations or none.
- **pnpm on PATH**: electron-builder runs `pnpm` itself, so `corepack pnpm` alone is not enough.
  If `corepack enable` cannot write to the Node directory, use
  `corepack enable pnpm --install-directory <a dir on PATH>`.
- **ONNX Runtime WASM** is imported with `?url` in the transcription worker, so Vite bundles it
  instead of onnxruntime-web fetching it from a CDN.
- **Models** are stored in `<userData>/models` and served to the renderer through the
  `burrow-model://` protocol. `transformers.js` has remote loading disabled.
- **GPU selection**: main sets Chromium's `force_high_performance_gpu` switch, and the
  transcription worker requests its WebGPU adapter with `powerPreference: 'high-performance'`,
  so laptops with integrated + discrete GPUs use the discrete one. node-llama-cpp picks its own
  backend (Metal → CUDA → Vulkan → CPU).
- **pnpm**: `.npmrc` uses `node-linker=hoisted`, which electron-builder needs to package
  dependencies. Packages allowed to run install scripts are listed under
  `pnpm.onlyBuiltDependencies`.
