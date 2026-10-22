/**
 * End-to-end tests that need real models. They use the models in BURROW_MODELS_DIR (default: the
 * app's normal model folder) and are skipped when a model is missing.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { launchApp } from './launch'

function defaultModelsDir(): string {
  if (process.platform === 'win32') return join(process.env.APPDATA ?? '', 'burrow', 'models')
  if (process.platform === 'darwin')
    return join(homedir(), 'Library', 'Application Support', 'burrow', 'models')
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'burrow', 'models')
}

const modelsDir = process.env.BURROW_MODELS_DIR ?? defaultModelsDir()
const whisper = join(
  modelsDir,
  'onnx-community',
  'whisper-base.en',
  'onnx',
  'decoder_model_merged_q4.onnx',
)
const whisperSmall = join(
  modelsDir,
  'onnx-community',
  'whisper-small.en',
  'onnx',
  'decoder_model_merged_q4.onnx',
)
const llm = join(modelsDir, 'llm', 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf')
const speech = resolve('tests/fixtures/speech.wav')

let app: ElectronApplication
let page: Page
let userData: string

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'burrow-e2e-'))
  app = await launchApp(
    { BURROW_USER_DATA: userData, BURROW_MODELS_DIR: modelsDir },
    // Feed a recorded voice in as the microphone.
    ['--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${speech}`],
  )
  page = await app.firstWindow()
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error('renderer:', msg.text())
  })
  await page.evaluate(() => window.burrow.settings.update({ captureSystemAudio: false }))
})

test.afterEach(async () => {
  await app.close()
  rmSync(userData, { recursive: true, force: true })
})

test('transcribes microphone audio live', async () => {
  test.skip(!existsSync(whisper), `Whisper model not found in ${modelsDir}`)
  test.setTimeout(180_000)

  await page.getByTestId('new-meeting').click()
  await page.getByTestId('record').click()
  const transcript = page.getByTestId('transcript')
  await expect(transcript).toContainText(/beta/i, { timeout: 120_000 })
  await expect(page.getByText(/GPU ·|CPU/).first()).toBeVisible()
  console.log('device:', await page.locator('.device').textContent())
  await page.getByTestId('record').click()
  await expect(page.getByTestId('record')).toContainText('Resume', { timeout: 60_000 })
  console.log('transcript:', await transcript.textContent())
})

test('re-transcribes the saved audio with a larger model after recording', async () => {
  test.skip(
    !existsSync(whisper) || !existsSync(whisperSmall),
    `Whisper models not found in ${modelsDir}`,
  )
  test.setTimeout(300_000)
  await page.evaluate(() =>
    window.burrow.settings.update({
      refineTranscriptionModelId: 'onnx-community/whisper-small.en',
    }),
  )

  await page.getByTestId('new-meeting').click()
  await page.getByTestId('record').click()
  const transcript = page.getByTestId('transcript')
  await expect(transcript).toContainText(/beta/i, { timeout: 120_000 })
  const meetingId = (await page.evaluate(() => window.burrow.meetings.list()))[0].id
  const audio = await page.evaluate((id) => window.burrow.audio.sessions(id), meetingId)
  expect(audio[0].tracks[0].samples).toBeGreaterThan(0)

  await page.getByTestId('record').click()
  const live = await page.evaluate((id) => window.burrow.transcript.list(id), meetingId)
  await expect(page.getByTestId('refine-status')).toBeVisible({ timeout: 60_000 })
  const started = Date.now()
  await expect(page.getByTestId('refine-status')).toBeHidden({ timeout: 240_000 })
  console.log(
    `refined ${audio[0].tracks[0].samples / 16000} s of audio in ${Date.now() - started} ms`,
  )

  const refined = await page.evaluate((id) => window.burrow.transcript.list(id), meetingId)
  console.log('live:', live.map((s) => s.text).join(' | '))
  console.log('refined:', refined.map((s) => s.text).join(' | '))
  expect(refined.length).toBeGreaterThan(0)
  expect(refined.map((s) => s.text).join(' ')).toMatch(/beta/i)
  // Every live segment was replaced, and the audio is gone.
  expect(refined.filter((s) => live.some((l) => l.id === s.id))).toEqual([])
  expect(await page.evaluate((id) => window.burrow.audio.sessions(id), meetingId)).toEqual([])
  await expect(transcript).toContainText(refined[0].text)
  await expect(page.getByTestId('saved-audio')).toBeHidden()
})

test('enhances notes with the local LLM', async () => {
  test.skip(!existsSync(llm), `LLM not found in ${modelsDir}`)
  test.setTimeout(600_000)

  const meetingId = await page.evaluate(async () => {
    const m = await window.burrow.meetings.create()
    await window.burrow.meetings.update(m.id, { notes: '<p>beta date?</p><p>pricing page</p>' })
    await window.burrow.transcript.append([
      {
        meetingId: m.id,
        speaker: 'them',
        startMs: 0,
        endMs: 4000,
        text: "Let's review the launch plan.",
      },
      {
        meetingId: m.id,
        speaker: 'them',
        startMs: 4000,
        endMs: 9000,
        text: 'We agreed to ship the beta on March fourth.',
      },
      {
        meetingId: m.id,
        speaker: 'me',
        startMs: 9000,
        endMs: 14000,
        text: 'Priya will update the pricing page, and Sam owns the customer email.',
      },
    ])
    return m.id
  })
  await page.reload()
  await page.getByTestId('meeting-list').getByRole('button').first().click()
  await page.getByTestId('enhance').click()
  await expect(page.getByTestId('enhance')).toHaveText('Regenerate', { timeout: 540_000 })

  const meeting = await page.evaluate((id) => window.burrow.meetings.get(id), meetingId)
  console.log('title:', meeting?.title)
  console.log('enhanced:', meeting?.enhancedNotes)
  console.log('llm:', JSON.stringify(await page.evaluate(() => window.burrow.llm.status())))
  expect(meeting?.enhancedNotes).toMatch(/March/i)
  expect(meeting?.enhancedNotes).toMatch(/Priya/)
})

test('answers questions about a meeting', async () => {
  test.skip(!existsSync(llm), `LLM not found in ${modelsDir}`)
  test.setTimeout(600_000)

  await page.evaluate(async () => {
    const m = await window.burrow.meetings.create()
    await window.burrow.meetings.update(m.id, { title: 'Launch sync' })
    await window.burrow.transcript.append([
      {
        meetingId: m.id,
        speaker: 'them',
        startMs: 0,
        endMs: 5000,
        text: 'We agreed to ship the beta on March fourth.',
      },
      {
        meetingId: m.id,
        speaker: 'me',
        startMs: 5000,
        endMs: 9000,
        text: 'Sam owns the customer email.',
      },
    ])
  })
  await page.reload()
  await page.getByTestId('meeting-list').getByRole('button').first().click()
  await page.getByRole('button', { name: 'Ask' }).click()
  await page.getByTestId('chat-input').fill('Who owns the customer email?')
  await page.getByTestId('chat-input').press('Enter')
  const answer = page.locator('.message.assistant').last()
  await expect(answer).toContainText('Sam', { timeout: 540_000 })
  await expect(page.getByRole('button', { name: 'Stop' })).toBeHidden({ timeout: 120_000 })
  console.log('answer:', await answer.textContent())
})
