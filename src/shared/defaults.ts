import type { ModelKind, Settings, Template } from './types'

export interface CatalogModel {
  id: string
  kind: ModelKind
  name: string
  description: string
  /** Hugging Face repository the files come from. */
  repo?: string
  /** Files to download, relative to the repository root. */
  files?: string[]
  /** npm package to download and unpack instead (used for the CUDA runtime). */
  npmPackage?: string
  /** `${process.platform}-${process.arch}` values this applies to. Defaults to all. */
  platforms?: string[]
  /** Transcription only: ONNX dtypes per sub-model, passed to transformers.js. */
  dtype?: Record<string, string>
  /** Transcription only: needs the WebGPU shader-f16 feature. */
  requiresF16?: boolean
}

const WHISPER_CONFIG_FILES = [
  'added_tokens.json',
  'config.json',
  'generation_config.json',
  'normalizer.json',
  'preprocessor_config.json',
  'special_tokens_map.json',
  'tokenizer.json',
  'tokenizer_config.json',
  'vocab.json',
]

export const MODEL_CATALOG: CatalogModel[] = [
  {
    id: 'onnx-community/whisper-base.en',
    kind: 'transcription',
    name: 'Whisper Base (English)',
    description: 'Fast and light. Good default for most machines.',
    repo: 'onnx-community/whisper-base.en',
    files: [
      ...WHISPER_CONFIG_FILES,
      'onnx/encoder_model.onnx',
      'onnx/decoder_model_merged_q4.onnx',
    ],
    dtype: { encoder_model: 'fp32', decoder_model_merged: 'q4' },
  },
  {
    id: 'onnx-community/whisper-small.en',
    kind: 'transcription',
    name: 'Whisper Small (English)',
    description: 'More accurate, needs a reasonable GPU for live use.',
    repo: 'onnx-community/whisper-small.en',
    files: [
      ...WHISPER_CONFIG_FILES,
      'onnx/encoder_model.onnx',
      'onnx/decoder_model_merged_q4.onnx',
    ],
    dtype: { encoder_model: 'fp32', decoder_model_merged: 'q4' },
  },
  {
    id: 'onnx-community/whisper-large-v3-turbo',
    kind: 'transcription',
    name: 'Whisper Large v3 Turbo (multilingual)',
    description: 'Best accuracy, any language. Needs a GPU with fp16 support.',
    repo: 'onnx-community/whisper-large-v3-turbo',
    files: [
      ...WHISPER_CONFIG_FILES,
      'onnx/encoder_model_fp16.onnx',
      'onnx/decoder_model_merged_q4.onnx',
    ],
    dtype: { encoder_model: 'fp16', decoder_model_merged: 'q4' },
    requiresF16: true,
  },
  {
    id: 'qwen3-4b-instruct-2507',
    kind: 'llm',
    name: 'Qwen3 4B Instruct',
    description: 'Strong summaries for its size. Recommended.',
    repo: 'unsloth/Qwen3-4B-Instruct-2507-GGUF',
    files: ['Qwen3-4B-Instruct-2507-Q4_K_M.gguf'],
  },
  {
    id: 'gemma-3-4b-it',
    kind: 'llm',
    name: 'Gemma 3 4B',
    description: 'Good writing quality, similar size to Qwen3 4B.',
    repo: 'unsloth/gemma-3-4b-it-GGUF',
    files: ['gemma-3-4b-it-Q4_K_M.gguf'],
  },
  {
    id: 'llama-3.2-3b-instruct',
    kind: 'llm',
    name: 'Llama 3.2 3B Instruct',
    description: 'Smaller and faster, for machines with less memory.',
    repo: 'bartowski/Llama-3.2-3B-Instruct-GGUF',
    files: ['Llama-3.2-3B-Instruct-Q4_K_M.gguf'],
  },
  {
    id: 'cuda-runtime-win-x64',
    kind: 'runtime',
    name: 'NVIDIA CUDA runtime',
    description:
      'Lets the language model use CUDA on NVIDIA GPUs without installing the CUDA Toolkit. Without it, NVIDIA GPUs use Vulkan.',
    npmPackage: '@node-llama-cpp/win-x64-cuda-ext',
    platforms: ['win32-x64'],
  },
  {
    id: 'cuda-runtime-linux-x64',
    kind: 'runtime',
    name: 'NVIDIA CUDA runtime',
    description:
      'Lets the language model use CUDA on NVIDIA GPUs without installing the CUDA Toolkit. Without it, NVIDIA GPUs use Vulkan.',
    npmPackage: '@node-llama-cpp/linux-x64-cuda-ext',
    platforms: ['linux-x64'],
  },
]

export const TEMPLATES: Template[] = [
  {
    id: 'general',
    name: 'General meeting',
    instructions: `Use these sections, skipping any that have no content:
## Summary
## Key points
## Decisions
## Action items (as a "- [ ]" checklist, with owners when mentioned)`,
  },
  {
    id: 'one-on-one',
    name: '1:1',
    instructions: `Use these sections, skipping any that have no content:
## Updates
## Discussion
## Feedback
## Action items (as a "- [ ]" checklist, with owners when mentioned)`,
  },
  {
    id: 'standup',
    name: 'Standup',
    instructions: `Group by person. For each person list:
- Yesterday
- Today
- Blockers
Finish with a short "## Follow-ups" section if any were raised.`,
  },
  {
    id: 'customer-call',
    name: 'Customer call',
    instructions: `Use these sections, skipping any that have no content:
## Context (who the customer is, attendees)
## Needs and pain points
## Feedback on our product
## Objections and concerns
## Next steps (as a "- [ ]" checklist, with owners when mentioned)`,
  },
  {
    id: 'interview',
    name: 'Interview',
    instructions: `Use these sections, skipping any that have no content:
## Candidate background
## Strengths
## Concerns
## Notable answers
## Recommendation (only if the notes or transcript make one clear)`,
  },
]

export const DEFAULT_SETTINGS: Settings = {
  transcriptionModelId: 'onnx-community/whisper-base.en',
  transcriptionDevice: 'auto',
  llmProvider: 'local',
  localLlmModelId: 'qwen3-4b-instruct-2507',
  openAiBaseUrl: 'http://localhost:11434/v1',
  openAiModel: 'qwen3:4b',
  captureSystemAudio: true,
  refineTranscriptionModelId: '',
  notesFolder: '',
  notesFolderTranscript: true,
  customTemplates: [],
}
