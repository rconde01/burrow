/**
 * Downloads the real CUDA runtime package through the UI, then runs the LLM with it installed.
 * Needs the network (~184 MB), so it only runs with BURROW_E2E_NETWORK=1. On machines without an
 * NVIDIA GPU, CUDA fails to start and the LLM must fall back to Vulkan or the CPU.
 */
import { existsSync, linkSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { launchApp } from './launch'

const platform = `${process.platform}-${process.arch}`
const runtimeId = `cuda-runtime-${platform.replace('win32', 'win')}`

function realModelsDir(): string {
  if (process.platform === 'win32') return join(process.env.APPDATA ?? '', 'burrow', 'models')
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'burrow', 'models')
}

test('downloads the CUDA runtime and still runs the LLM', async () => {
  test.skip(!process.env.BURROW_E2E_NETWORK, 'Set BURROW_E2E_NETWORK=1 to run download tests')
  test.skip(!['win32-x64', 'linux-x64'].includes(platform), 'No CUDA runtime for this platform')
  test.setTimeout(1_200_000)

  const userData = mkdtempSync(join(tmpdir(), 'burrow-e2e-'))
  const modelsDir = join(userData, 'models')
  // Hard-link the real LLM in rather than copying gigabytes, when it is on the same drive.
  const gguf = join(realModelsDir(), 'llm', 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf')
  let haveLlm = false
  if (existsSync(gguf)) {
    mkdirSync(join(modelsDir, 'llm'), { recursive: true })
    try {
      linkSync(gguf, join(modelsDir, 'llm', 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf'))
      haveLlm = true
    } catch {
      // Different drive; skip the LLM half.
    }
  }

  const app = await launchApp({ BURROW_USER_DATA: userData, BURROW_MODELS_DIR: modelsDir })
  try {
    const page = await app.firstWindow()
    await page.getByTestId('open-settings').click()
    const row = page.getByTestId(`model-${runtimeId}`)
    await row.getByRole('button', { name: 'Download' }).click()
    await expect(row.getByRole('button', { name: 'Remove' })).toBeVisible({ timeout: 1_100_000 })
    expect(existsSync(join(modelsDir, 'runtime', runtimeId, 'package', 'package.json'))).toBe(true)

    if (!haveLlm) return
    const answer = await page.evaluate(async () => {
      const m = await window.burrow.meetings.create()
      await window.burrow.transcript.append([
        { meetingId: m.id, speaker: 'them', startMs: 0, endMs: 1000, text: 'Sam owns the email.' },
      ])
      return new Promise<string>((resolve, reject) => {
        let text = ''
        window.burrow.llm.onChunk((chunk) => {
          if (chunk.text) text += chunk.text
          if (chunk.error) reject(new Error(chunk.error))
          else if (chunk.done) resolve(text)
        })
        void window.burrow.llm.chat(m.id, [{ role: 'user', content: 'Who owns the email?' }])
      })
    })
    const status = await page.evaluate(() => window.burrow.llm.status())
    console.log('answer:', answer, '| backend:', status.gpu, status.gpuLayers)
    expect(answer).toContain('Sam')
  } finally {
    await app.close()
    rmSync(userData, { recursive: true, force: true })
  }
})
