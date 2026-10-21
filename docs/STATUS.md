# Status and roadmap

## Working and verified

Verified on Windows 11 (AMD Ryzen 9 8945HS, Radeon 780M iGPU) by the e2e suite:

- Notes editor, autosave, persistence across restarts, full-text search with highlighting
- Live microphone transcription with Whisper base.en on **WebGPU** (high-performance adapter,
  RDNA 3): about 0.5 s per utterance after a one-off ~20 s model load (preloaded at startup)
- System audio loopback track acquisition on Windows
- No network requests from the app apart from model downloads
- Windows installer (`pnpm package`, ~308 MB): the e2e suite passes against the packaged app
- Settings: model catalog, download progress, offline import from a folder, custom templates

## Implemented, not yet verified

- macOS and Linux system audio (Chromium feature flags; see ARCHITECTURE.md)
- NVIDIA / Intel / Apple GPUs. The code paths are the same (WebGPU, llama.cpp backends), but
  they have not been run on that hardware yet
- macOS and Linux installers built by `pnpm package`
- Echo filtering when using speakers (unit tested, not tested with real audio)

## Next

- Meeting detection: prompt to start recording when a call app starts using the mic
- Calendar: import a local `.ics` file or URL for meeting titles and attendees
- Speaker diarization within "Them" (currently everyone remote is one speaker)
- Export to Markdown files; optional folder sync of notes as Markdown
- Optional encryption at rest for the database
- Auto-update (via a self-hosted or internal update feed, never a cloud service)
