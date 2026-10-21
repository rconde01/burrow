# Burrow architecture

Burrow is a local-only, Granola-style meeting notepad. You jot rough notes during a meeting
while Burrow transcribes your microphone ("Me") and the system audio ("Them"). Afterwards a
local LLM combines your notes and the transcript into enhanced notes. **Nothing leaves the
machine** apart from optional one-time model downloads, which can also be imported manually
for locked-down environments.

## Stack

| Concern       | Choice                                                                                                                                                     |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shell         | Electron, built with `electron-vite`, packaged by `electron-builder`                                                                                       |
| UI            | Svelte 5 + TypeScript                                                                                                                                      |
| Notes editor  | TipTap (ProseMirror)                                                                                                                                       |
| Storage       | SQLite (`node:sqlite`, built into Electron's Node, no native rebuild)                                                                                      |
| Transcription | Whisper via `@huggingface/transformers` in a Web Worker, WebGPU with WASM fallback                                                                         |
| LLM           | `node-llama-cpp` (prebuilt Metal / CUDA / Vulkan / CPU binaries) in an Electron utility process, or any OpenAI-compatible local server (Ollama, LM Studio) |
| Tooling       | pnpm, ESLint (flat config), Prettier, Playwright (e2e + unit)                                                                                              |

No first-party native code: the GPU-heavy pieces come as prebuilt packages.

## GPU coverage

| Hardware      | Transcription (WebGPU via Dawn) | LLM (llama.cpp backend) |
| ------------- | ------------------------------- | ----------------------- |
| NVIDIA        | D3D12 / Vulkan                  | CUDA, else Vulkan       |
| AMD           | D3D12 / Vulkan                  | Vulkan                  |
| Intel         | D3D12 / Vulkan                  | Vulkan                  |
| Apple Silicon | Metal                           | Metal                   |
| No usable GPU | WASM (CPU)                      | CPU                     |

## Processes

```
┌──────────────── renderer (Svelte) ────────────────┐
│ UI, TipTap editor                                  │
│ AudioCapture: mic (getUserMedia) + system loopback │
│   (getDisplayMedia) → AudioWorklet → 16 kHz mono   │
│ transcriber.worker: VAD-chunked Whisper (WebGPU)   │
└───────────────▲───────────────────────────────────┘
                │ typed IPC via preload (contextBridge)
┌───────────────┴──────────── main ─────────────────┐
│ SQLite store (meetings, notes, transcript, FTS)    │
│ display-media handler → loopback audio             │
│ model manager (downloads / imports into userData)  │
│ burrow-model:// protocol → serves model files      │
└───────────────▲───────────────────────────────────┘
                │ MessagePort
┌───────────────┴──────── utility process ──────────┐
│ node-llama-cpp: enhance notes, chat with meeting   │
└────────────────────────────────────────────────────┘
```

### System audio

The main process answers `getDisplayMedia` with `{ audio: 'loopback' }` and no picker, and the
renderer drops the video track.

| Platform  | How                                                                                                                                                                                             | Status                |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| Windows   | WASAPI loopback, built into Chromium                                                                                                                                                            | Verified (Windows 11) |
| macOS 13+ | ScreenCaptureKit / CoreAudio tap via the `MacLoopbackAudioForScreenShare` and `MacCatapLoopbackAudioForScreenShare` Chromium features. Needs the Screen Recording (or system audio) permission. | Not yet verified      |
| Linux     | PulseAudio / PipeWire via the `PulseaudioLoopbackForScreenShare` Chromium feature                                                                                                               | Not yet verified      |

If system audio cannot be captured, recording continues with the microphone only and the UI
shows a warning.

Mic and system audio are transcribed as separate streams, which gives "Me" and "Them"
speaker labels without diarization.

## Data

Everything lives under Electron's `userData` directory:

- `burrow.db`: SQLite database
- `models/`: Whisper (ONNX) and LLM (GGUF) models

See [DEVELOPMENT.md](DEVELOPMENT.md) for setup and scripts.
