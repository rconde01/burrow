/**
 * When the user is on speakers, the microphone re-hears the other participants, so the same words
 * get transcribed as both "Me" and "Them". Chromium's echo canceller only knows about audio that
 * Chromium itself plays, so these duplicates are filtered by comparing text and timing.
 */

export interface TimedText {
  startMs: number
  endMs: number
  text: string
}

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
}

/** Fraction of the mic utterance's words that also appear in the system utterance. */
export function overlapRatio(mic: string, system: string): number {
  const micWords = words(mic)
  if (!micWords.length) return 0
  const systemWords = new Set(words(system))
  return micWords.filter((w) => systemWords.has(w)).length / micWords.length
}

/** How far apart two utterances can be and still count as the same speech. */
export const ECHO_TIME_SLACK_MS = 1500

/** True when a mic utterance looks like an echo of something heard on system audio. */
export function isEcho(mic: TimedText, system: TimedText[], threshold = 0.6): boolean {
  return system.some(
    (s) =>
      s.startMs - ECHO_TIME_SLACK_MS < mic.endMs &&
      mic.startMs < s.endMs + ECHO_TIME_SLACK_MS &&
      overlapRatio(mic.text, s.text) >= threshold,
  )
}
