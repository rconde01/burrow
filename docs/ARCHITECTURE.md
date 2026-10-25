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
| Notes editor  | TipTap with its Markdown extension                                                                                                                         |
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

Mic utterances are checked for echoes once the system-audio track has been transcribed past their
end (the segmenter reports how far its output is settled), so the check works however far
behind transcription is, with a 30 s cap.

Mic and system audio are transcribed as separate streams, which gives "Me" and "Them"
speaker labels without diarization.

### Re-transcribing after the meeting

Live transcription has to keep up in real time, which limits the model size, and on integrated
GPUs it shares memory with everything else. With **After recording** set in Settings, Burrow
also saves each speaker's audio (16 kHz 16-bit PCM, about 115 MB per hour for both tracks) to
`audio/<meeting>/<session start>-<speaker>.pcm` while it records. When recording stops it loads
the larger model, runs the same VAD and echo filter over the saved audio (with utterances up to
28 s, close to Whisper's 30 s window), replaces that session's live segments in one transaction,
and deletes the audio. Enhance waits for it; **Skip** stops it and keeps the audio, and starting
another recording does the same. Meetings with leftover audio (skipped, failed or interrupted by
quitting) offer **Improve transcript** and **Delete audio**. Deleting a meeting deletes its audio.

### GPU memory

Integrated GPUs (AMD APUs, Intel, Apple Silicon) share system memory, so llama.cpp's estimates
can be optimistic, and allocations can fail when the rest of the system is busy. The context is
capped at 16k tokens (about an hour of transcript). If the GPU runs out of memory before any
output is produced, the main process restarts the LLM utility process with half as many layers
offloaded and resends unfinished requests, repeating down to CPU only. A fresh process matters:
after a Vulkan out-of-memory error, the device is not reliably usable within the same process.

## Data

Everything lives under Electron's `userData` directory:

- `burrow.db`: SQLite database. Notes (yours and the enhanced ones) are stored as Markdown; the
  search index holds a copy with the syntax stripped. Schema changes use `PRAGMA user_version`
- The **notes folder**, if chosen in Settings: one Markdown file per meeting at
  `<folder>/<year>/<month>/<date> <time> <title>.md` (local time), with YAML front matter
  (`title`, `date`, `template`, `burrow_id`), the enhanced notes, your notes and optionally the
  transcript. The main process rewrites a file about 1.5 s after its meeting changes (and before
  quitting), via a temporary file and rename. The path each meeting was written to is kept in the
  database, so a new title renames the file and deleting the meeting deletes it. Name clashes get
  ` (2)`, and files Burrow did not write are never overwritten. Sync is one way: edits made to
  the files are not read back
- `audio/`: recordings waiting to be re-transcribed, when that is enabled (deleted afterwards)
- `models/`: Whisper (ONNX) and LLM (GGUF) models, plus the optional CUDA runtime in `runtime/`

See [DEVELOPMENT.md](DEVELOPMENT.md) for setup and scripts.
