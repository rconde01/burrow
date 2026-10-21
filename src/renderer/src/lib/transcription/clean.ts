/**
 * Whisper tends to "hear" stock phrases or sound tags in silence and noise. These are dropped
 * when they make up the whole utterance.
 */
const HALLUCINATIONS = [
  /^thank(s| you)( (so|very) much)?( for watching)?[.!]?$/i,
  /^(please )?subscribe[.!]?$/i,
  /^you[.!]?$/i,
  /^bye[.!]?$/i,
  /^\.+$/,
]

/** Normalises Whisper output, returning '' for text that should be discarded. */
export function cleanTranscript(text: string): string {
  const cleaned = text
    // Sound tags such as [BLANK_AUDIO], [Music], (laughs), *coughs*.
    .replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned || HALLUCINATIONS.some((re) => re.test(cleaned))) return ''
  return cleaned
}
