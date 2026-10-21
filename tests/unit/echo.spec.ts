import { expect, test } from '@playwright/test'
import { isEcho, overlapRatio } from '../../src/renderer/src/lib/transcription/echo'

test('overlapRatio ignores case and punctuation', () => {
  expect(overlapRatio('We ship the beta, in March!', 'we ship the beta in march')).toBe(1)
  expect(overlapRatio('Sounds good to me', 'We ship the beta in March')).toBe(0)
  expect(overlapRatio('', 'anything')).toBe(0)
})

test('isEcho matches overlapping speech with similar words', () => {
  const system = [
    { startMs: 10_000, endMs: 14_000, text: 'We agreed to ship the beta on March 4.' },
  ]
  // Echo picked up by the mic: slightly different recognition, overlapping time.
  expect(
    isEcho(
      { startMs: 10_200, endMs: 14_100, text: 'agreed to ship the beta on March four' },
      system,
    ),
  ).toBe(true)
  // Same words, but much later: the user repeating it is not an echo.
  expect(
    isEcho(
      { startMs: 40_000, endMs: 43_000, text: 'We agreed to ship the beta on March 4.' },
      system,
    ),
  ).toBe(false)
  // Overlapping in time but different words: the user talking over them.
  expect(isEcho({ startMs: 11_000, endMs: 12_000, text: 'Can you repeat that?' }, system)).toBe(
    false,
  )
})
