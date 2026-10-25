/**
 * System audio ("Them") end to end through the real loopback device. Speech is played through
 * the default output device while a recording is fed in as the microphone. Audible, and needs an
 * output device, so it is opt-in with BURROW_E2E_SYSTEM_AUDIO=1.
 *
 * Chromium's --use-fake-device-for-media-stream would also replace system audio with the fake
 * file, so the microphone is faked by patching getUserMedia in the page instead.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import type { TranscriptSegment } from '../../src/shared/types'
import { launchApp } from './launch'
import { modelsDir } from './models-dir'

const whisper = join(
  modelsDir,
  'onnx-community',
  'whisper-base.en',
  'onnx',
  'decoder_model_merged_q4.onnx',
)
const micSpeech = resolve('tests/fixtures/speech.wav')
const remoteSpeech = resolve('tests/fixtures/remote-speech.wav')

/** Plays a WAV file from a separate process, as a call app would. Resolves when it ends. */
function playFromProcess(file: string): Promise<void> {
  const [command, args] =
    process.platform === 'win32'
      ? [
          'powershell',
          ['-NoProfile', '-Command', `(New-Object Media.SoundPlayer '${file}').PlaySync()`],
        ]
      : process.platform === 'darwin'
        ? ['afplay', [file]]
        : ['paplay', [file]]
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'ignore' })
    child.on('error', reject)
    child.on('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}`)),
    )
  })
}

/**
 * Makes getUserMedia return a silent stream, and defines window.__mic.play(), which plays the
 * WAV into it, optionally also through the speakers at the same moment (to produce an echo).
 */
async function fakeMicrophone(page: Page, wav: Buffer): Promise<void> {
  await page.evaluate(async (base64) => {
    const context = new AudioContext()
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
    const buffer = await context.decodeAudioData(bytes.buffer)
    const destination = context.createMediaStreamDestination()
    const w = window as unknown as { __mic: { play(alsoSpeakers: boolean): Promise<void> } }
    w.__mic = {
      async play(alsoSpeakers) {
        await context.resume()
        const source = context.createBufferSource()
        source.buffer = buffer
        source.connect(destination)
        if (alsoSpeakers) source.connect(context.destination)
        source.start()
        await new Promise((r) => (source.onended = r))
      },
    }
    navigator.mediaDevices.getUserMedia = async () => destination.stream
  }, wav.toString('base64'))
}

const describe = (segments: TranscriptSegment[]): string =>
  segments.map((s) => `${s.speaker} ${s.startMs}-${s.endMs}: ${s.text}`).join('\n')

let app: ElectronApplication
let page: Page
let userData: string

test.skip(!process.env.BURROW_E2E_SYSTEM_AUDIO, 'Plays audio aloud; set BURROW_E2E_SYSTEM_AUDIO=1')

test.beforeEach(async () => {
  test.skip(!existsSync(whisper), `Whisper model not found in ${modelsDir}`)
  userData = mkdtempSync(join(tmpdir(), 'burrow-e2e-'))
  app = await launchApp({ BURROW_USER_DATA: userData, BURROW_MODELS_DIR: modelsDir })
  page = await app.firstWindow()
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error('renderer:', msg.text())
  })
  await fakeMicrophone(page, readFileSync(micSpeech))
})

test.afterEach(async () => {
  await app?.close()
  if (userData) rmSync(userData, { recursive: true, force: true })
})

async function record(during: () => Promise<unknown>): Promise<TranscriptSegment[]> {
  await page.getByTestId('new-meeting').click()
  await page.getByTestId('record').click()
  await expect(page.getByTestId('record')).toContainText('Stop', { timeout: 60_000 })
  await expect(page.getByText('System audio is unavailable')).toHaveCount(0)
  await during()
  // Let the last utterances close and be transcribed.
  await page.waitForTimeout(2000)
  await page.getByTestId('record').click()
  await expect(page.getByTestId('record')).toContainText('Resume', { timeout: 60_000 })
  const id = (await page.evaluate(() => window.burrow.meetings.list()))[0].id
  const segments = await page.evaluate((m) => window.burrow.transcript.list(m), id)
  console.log(describe(segments))
  return segments
}

const textOf = (segments: TranscriptSegment[], speaker: 'me' | 'them'): string =>
  segments
    .filter((s) => s.speaker === speaker)
    .map((s) => s.text)
    .join(' ')

test('transcribes system audio as Them, separately from the microphone', async () => {
  test.setTimeout(180_000)
  const segments = await record(() =>
    Promise.all([page.evaluate(() => window.__mic.play(false)), playFromProcess(remoteSpeech)]),
  )
  expect(textOf(segments, 'them')).toMatch(/budget/i)
  expect(textOf(segments, 'them')).toMatch(/Friday/i)
  expect(textOf(segments, 'them')).not.toMatch(/beta/i)
  expect(textOf(segments, 'me')).toMatch(/beta/i)
  expect(textOf(segments, 'me')).not.toMatch(/budget/i)
})

test('drops mic echoes of system audio', async () => {
  test.setTimeout(180_000)
  // The same speech reaches the mic and the speakers at once, like a call heard on speakers.
  const segments = await record(() => page.evaluate(() => window.__mic.play(true)))
  expect(textOf(segments, 'them')).toMatch(/beta/i)
  expect(textOf(segments, 'me')).toBe('')
})

declare global {
  interface Window {
    __mic: { play(alsoSpeakers: boolean): Promise<void> }
  }
}
