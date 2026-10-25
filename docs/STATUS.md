# Status and roadmap

## Working and verified

Verified on Windows 11 (AMD Ryzen 9 8945HS, Radeon 780M iGPU) by the e2e suite:

- Notes editor, autosave, persistence across restarts, full-text search with highlighting
- Live microphone transcription with Whisper base.en on **WebGPU** (high-performance adapter,
  RDNA 3): about 0.5 s per utterance after a ~2.5 s model load (preloaded at startup)
- System audio on Windows through the real WASAPI loopback: speech played by another process is
  transcribed as "Them", separately from the mic, and mic echoes of it are dropped (including
  when transcription runs behind)
- Enhance and Ask with Qwen3 4B through llama.cpp on **Vulkan**. On this iGPU, full offload ran
  out of device memory under system memory pressure; Burrow restarts the LLM process with half
  the layers on the GPU (here 18/37) and retries, down to CPU only. ~20 s for a short meeting
- No network requests from the app apart from model downloads
- Windows installer (`pnpm package`, ~308 MB): the e2e suite passes against the packaged app
- Notes stored as Markdown, with checklists, Copy and Export to `.md`
- Downloads pinned to exact commits with SHA-256/512 checks and resume; optional CUDA runtime
  download
- Re-transcription after recording with a larger Whisper model, replacing the live transcript
  and deleting the saved audio. A ~15 s test recording took ~5 s with Whisper Small and
  ~12 s with Whisper Large v3 Turbo, model load included. Not yet measured on hour-long
  meetings
- Notes folder: Markdown files per meeting under year/month folders, renamed and deleted with
  their meetings
- Settings: model catalog, download progress, offline import from a folder, custom templates

## Implemented, not yet verified

- macOS and Linux system audio (Chromium feature flags; see ARCHITECTURE.md)
- CUDA through the downloadable runtime on an NVIDIA GPU (download, verification, unpacking and
  fallback to Vulkan are verified on AMD; the CUDA path itself needs NVIDIA hardware)
- NVIDIA / Intel / Apple GPUs. The code paths are the same (WebGPU, llama.cpp backends), but
  they have not been run on that hardware yet
- macOS and Linux installers built by `pnpm package`
- Echo filtering with a real microphone in a room (tested with a simulated echo only)

## Next

- Meeting detection: prompt to start recording when a call app starts using the mic
- Calendar: import a local `.ics` file or URL for meeting titles and attendees
- Speaker diarization within "Them" (currently everyone remote is one speaker)
- Optional folder sync of notes as Markdown files
- Optional encryption at rest for the database
- Auto-update (via a self-hosted or internal update feed, never a cloud service)
