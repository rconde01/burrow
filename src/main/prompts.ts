import type { ChatMessage, Meeting, Template, TranscriptSegment } from '../shared/types'

/** Rough characters-per-token ratio, used to keep prompts inside the context window. */
const CHARS_PER_TOKEN = 4

export interface Prompt {
  system: string
  messages: ChatMessage[]
}

function formatTime(ms: number): string {
  const total = Math.floor(ms / 1000)
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${s.toString().padStart(2, '0')}`
}

export function formatTranscript(segments: TranscriptSegment[]): string {
  return segments
    .map((s) => `[${formatTime(s.startMs)}] ${s.speaker === 'me' ? 'Me' : 'Them'}: ${s.text}`)
    .join('\n')
}

/**
 * Keeps the transcript within maxChars. When it is too long, keeps the start and the end
 * (introductions and wrap-up carry the most signal) and drops the middle.
 */
export function fitTranscript(transcript: string, maxChars: number): string {
  if (transcript.length <= maxChars) return transcript
  const marker = '\n[… middle of transcript omitted for length …]\n'
  const half = Math.max(0, Math.floor((maxChars - marker.length) / 2))
  return transcript.slice(0, half) + marker + transcript.slice(transcript.length - half)
}

function budgetChars(contextTokens: number, reservedTokens: number): number {
  return Math.max(2000, (contextTokens - reservedTokens) * CHARS_PER_TOKEN)
}

export function buildEnhancePrompt(
  meeting: Meeting,
  transcript: TranscriptSegment[],
  template: Template,
  contextTokens: number,
): Prompt {
  const notes = meeting.notes.trim()
  const system = `You are an expert note-taker. You turn a person's rough meeting notes and the meeting transcript into clear, well-organised notes.

Rules:
- The user's own notes show what they care about. Every point in them must appear in your output, expanded with relevant detail from the transcript.
- Add other important points from the transcript.
- "Me" in the transcript is the user; "Them" is everyone else on the call. Never write "Me" or "Them" in the notes: use names when known, otherwise phrase it neutrally.
- Be concise. Use short bullet points. Do not invent facts that are not in the notes or transcript.
- Output GitHub-flavoured Markdown only, with no preamble or closing remarks.

${template.instructions}`

  const fixed = system.length + notes.length + 500
  const transcriptText = fitTranscript(
    formatTranscript(transcript),
    budgetChars(contextTokens, 1500) - fixed,
  )

  const content = `Meeting title: ${meeting.title || 'Untitled'}

My notes:
${notes || '(none)'}

Transcript:
${transcriptText || '(no transcript)'}`

  return { system, messages: [{ role: 'user', content }] }
}

export function buildChatPrompt(
  meeting: Meeting,
  transcript: TranscriptSegment[],
  history: ChatMessage[],
  contextTokens: number,
): Prompt {
  const notes = meeting.enhancedNotes ?? meeting.notes
  const historyChars = history.reduce((n, m) => n + m.content.length, 0)
  const transcriptText = fitTranscript(
    formatTranscript(transcript),
    budgetChars(contextTokens, 1000) - notes.length - historyChars - 800,
  )
  const system = `You answer questions about a meeting using its notes and transcript. "Me" in the transcript is the user. Answer concisely in Markdown. If the answer is not in the material, say so.

Meeting title: ${meeting.title || 'Untitled'}

Notes:
${notes || '(none)'}

Transcript:
${transcriptText || '(no transcript)'}`
  return { system, messages: history }
}

/** Asks for a short meeting title based on the generated notes. */
export function buildTitlePrompt(notesMarkdown: string): Prompt {
  return {
    system:
      'Write a short title (at most 6 words) for a meeting, based on its notes. Reply with the title only, no quotes or punctuation at the end.',
    messages: [{ role: 'user', content: notesMarkdown.slice(0, 4000) }],
  }
}
