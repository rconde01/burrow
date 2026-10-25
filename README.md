# Burrow

A private, local-only take on [Granola](https://granola.ai): jot rough notes during a meeting
while Burrow transcribes it, then let a local LLM turn your notes and the transcript into clean,
structured meeting notes.

**Nothing leaves your computer.** Transcription and the language model run on your own
hardware, and notes live in a local SQLite database. Audio is only stored if you turn on
re-transcription after meetings, and only until that finishes. The only network access is an
optional one-time model download, and models can also be imported from files for locked-down
machines.

![Burrow showing enhanced meeting notes next to the live transcript](docs/screenshot.png)

## Features

- Notes editor that stays out of your way during the meeting
- Live transcription of your microphone (**Me**) and system audio (**Them**) with Whisper,
  accelerated by WebGPU on NVIDIA, AMD, Intel and Apple Silicon, with a CPU fallback
- **Enhance**: merges your notes with the transcript, using templates (general, 1:1, standup,
  customer call, interview)
- **Ask**: chat with a meeting ("what did we decide about pricing?")
- Full-text search across titles, notes and transcripts
- Optional **re-transcription after the meeting** with a larger Whisper model, which is more
  accurate than the live transcript. The audio is kept on disk only until that finishes
- Echo filtering, so remote speech picked up by your mic on speakers is not transcribed twice
- Notes are Markdown: copy them (as Markdown or rich text) or export a `.md` file. Action items
  are checklists
- Optional **notes folder**: every meeting is also kept as a Markdown file, organised by year and
  month (`2026/10/2026-10-25 1430 Quarterly planning.md`), for Obsidian, a synced drive or grep
- Built-in llama.cpp runtime (Metal / CUDA / Vulkan / CPU), or any OpenAI-compatible local
  server such as Ollama or LM Studio

## Getting started

```sh
corepack enable   # or: npm i -g pnpm
pnpm install
pnpm dev
```

Then open **Settings**, download a transcription model and a language model, and start a note.

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for scripts and testing, and
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how it fits together, and
[docs/STATUS.md](docs/STATUS.md) for what is verified and what is next.
