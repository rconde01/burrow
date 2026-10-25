import { expect, test } from '@playwright/test'
import { SAMPLE_RATE, Segmenter } from '../../src/renderer/src/lib/transcription/segmenter'

function tone(ms: number, amplitude = 0.2): Float32Array {
  const out = new Float32Array((SAMPLE_RATE * ms) / 1000)
  for (let i = 0; i < out.length; i++)
    out[i] = amplitude * Math.sin((2 * Math.PI * 220 * i) / SAMPLE_RATE)
  return out
}

function silence(ms: number): Float32Array {
  return new Float32Array((SAMPLE_RATE * ms) / 1000)
}

test('emits an utterance after speech followed by a pause', () => {
  const segmenter = new Segmenter()
  expect(segmenter.push(silence(1000))).toEqual([])
  expect(segmenter.push(tone(1500))).toEqual([])
  const [utterance] = segmenter.push(silence(1000))
  expect(utterance).toBeDefined()
  // Starts just before the speech (pre-roll) and ends shortly after it.
  expect(utterance.startMs).toBeGreaterThanOrEqual(700)
  expect(utterance.startMs).toBeLessThanOrEqual(1000)
  expect(utterance.endMs).toBeGreaterThanOrEqual(2500)
  expect(utterance.endMs).toBeLessThanOrEqual(2800)
})

test('ignores blips shorter than the minimum speech length', () => {
  const segmenter = new Segmenter()
  segmenter.push(silence(500))
  segmenter.push(tone(150))
  expect(segmenter.push(silence(1500))).toEqual([])
})

test('force-splits long continuous speech', () => {
  const segmenter = new Segmenter({ maxSegmentMs: 5000 })
  const utterances = segmenter.push(tone(12_000))
  expect(utterances).toHaveLength(2)
  expect(utterances[1].startMs).toBe(utterances[0].endMs)
  expect(segmenter.flush()).not.toBeNull()
})

test('handles audio arriving in small, unaligned chunks', () => {
  const segmenter = new Segmenter()
  const audio = [silence(500), tone(1000), silence(1000)]
  const out = []
  for (const block of audio) {
    for (let i = 0; i < block.length; i += 517) out.push(...segmenter.push(block.slice(i, i + 517)))
  }
  expect(out).toHaveLength(1)
})

test('settledMs never passes the start of an utterance not yet returned', () => {
  const segmenter = new Segmenter()
  segmenter.push(silence(1000))
  // Idle: a new utterance could still start up to the pre-roll before now.
  expect(segmenter.settledMs()).toBe(990 - 240) // 33 whole 30 ms frames
  segmenter.push(tone(1500))
  // In speech: held at the utterance start until it is returned.
  const start = segmenter.settledMs()
  expect(start).toBeLessThanOrEqual(1000)
  const [utterance] = segmenter.push(silence(1000))
  expect(utterance.startMs).toBe(start)
  expect(segmenter.settledMs()).toBeGreaterThan(utterance.endMs)
})
