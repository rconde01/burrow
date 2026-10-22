import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { AudioStore } from '../../src/main/audio'
import { Store } from '../../src/main/db'
import { floatToPcm16, pcm16ToFloat } from '../../src/renderer/src/lib/audio/pcm16'

let dir: string

test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'burrow-audio-'))
})

test.afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const bytes = (samples: number[]): Uint8Array => new Uint8Array(Int16Array.from(samples).buffer)

test('AudioStore appends tracks per session and reads them back', () => {
  const audio = new AudioStore(dir)
  audio.append('m1', 0, 'me', bytes([1, 2, 3]))
  audio.append('m1', 0, 'me', bytes([4, 5]))
  audio.append('m1', 0, 'them', bytes([9]))
  audio.append('m1', 60_000, 'me', bytes([7, 8]))

  expect(audio.sessions('m1')).toEqual([
    {
      meetingId: 'm1',
      startMs: 0,
      tracks: expect.arrayContaining([
        { speaker: 'me', samples: 5 },
        { speaker: 'them', samples: 1 },
      ]),
    },
    { meetingId: 'm1', startMs: 60_000, tracks: [{ speaker: 'me', samples: 2 }] },
  ])
  const read = audio.read('m1', 0, 'me', 1, 10)
  expect([...new Int16Array(read.slice().buffer)]).toEqual([2, 3, 4, 5])

  audio.discard('m1', 0)
  expect(audio.sessions('m1').map((s) => s.startMs)).toEqual([60_000])
  audio.discard('m1', 60_000)
  expect(existsSync(join(dir, 'm1'))).toBe(false)
  expect(audio.sessions('m1')).toEqual([])
})

test('AudioStore rejects ids that could escape its folder', () => {
  const audio = new AudioStore(dir)
  expect(() => audio.append('../x', 0, 'me', bytes([1]))).toThrow()
  expect(() => audio.read('m1', 0, '../me' as never, 0, 1)).toThrow()
})

test('PCM conversion round-trips within 16-bit precision and clamps', () => {
  const input = Float32Array.from([0, 0.5, -0.5, 1, -1, 2, -2])
  const pcm = floatToPcm16([input.subarray(0, 3), input.subarray(3)])
  expect([...pcm]).toEqual([0, 16384, -16384, 32767, -32768, 32767, -32768])
  const back = pcm16ToFloat(pcm)
  for (let i = 0; i < 5; i++) expect(back[i]).toBeCloseTo(input[i], 4)
})

test('replaceTranscript swaps one session and keeps the rest', () => {
  const store = new Store(join(dir, 'test.db'))
  try {
    const m = store.createMeeting('general')
    const seg = (startMs: number, text: string) => ({
      meetingId: m.id,
      speaker: 'me' as const,
      startMs,
      endMs: startMs + 1000,
      text,
    })
    store.appendTranscript([seg(0, 'live one'), seg(5000, 'live two'), seg(70_000, 'later')])
    store.replaceTranscript(m.id, 0, 60_000, [seg(0, 'refined whole sentence')])
    expect(store.listTranscript(m.id).map((s) => s.text)).toEqual([
      'refined whole sentence',
      'later',
    ])
    expect(store.listMeetings('refined').map((x) => x.id)).toEqual([m.id])
    expect(store.listMeetings('live')).toEqual([])
  } finally {
    store.close()
  }
})
