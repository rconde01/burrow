import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test'

let app: ElectronApplication
let page: Page
let userData: string

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'burrow-e2e-'))
  app = await electron.launch({
    args: ['.'],
    env: { ...process.env, BURROW_USER_DATA: userData },
  })
  page = await app.firstWindow()
  page.on('pageerror', (err) => console.error('renderer error:', err))
})

test.afterEach(async () => {
  await app.close()
  rmSync(userData, { recursive: true, force: true })
})

test('creates a meeting, takes notes and finds it by search', async () => {
  await expect(page.getByRole('heading', { name: 'Welcome to Burrow' })).toBeVisible()
  await page.getByTestId('new-meeting').click()

  await page.getByTestId('meeting-title').fill('Quarterly planning')
  await page.getByTestId('notes-editor').click()
  await page.keyboard.type('Discuss the hiring budget')

  const list = page.getByTestId('meeting-list')
  await expect(list.getByRole('button', { name: /Quarterly planning/ })).toBeVisible()

  // Notes are saved, so a search on their content finds the meeting.
  await page.getByPlaceholder('Search notes and transcripts').fill('hiring')
  await expect(list.locator('mark', { hasText: 'hiring' })).toBeVisible()
})

test('notes persist across restarts', async () => {
  await page.getByTestId('new-meeting').click()
  await page.getByTestId('meeting-title').fill('Persistent')
  await page.getByTestId('notes-editor').click()
  await page.keyboard.type('Remember this')
  // Wait for the debounced save.
  await page.waitForTimeout(800)
  await app.close()

  app = await electron.launch({ args: ['.'], env: { ...process.env, BURROW_USER_DATA: userData } })
  page = await app.firstWindow()
  await expect(page.getByTestId('meeting-title')).toHaveValue('Persistent')
  await expect(page.getByTestId('notes-editor')).toContainText('Remember this')
})

test('settings list models and explain missing ones when recording', async () => {
  await page.getByTestId('open-settings').click()
  const settings = page.getByTestId('settings')
  await expect(settings.getByText('Whisper Base (English)')).toBeVisible()
  await expect(settings.getByText('Qwen3 4B Instruct')).toBeVisible()

  await page.getByTestId('new-meeting').click()
  await page.getByTestId('record').click()
  await expect(page.getByText(/is not downloaded yet/)).toBeVisible()
})

test('uses only bundled assets and the local model protocol', async () => {
  const remote: string[] = []
  page.on('request', (request) => {
    const url = request.url()
    if (/^https?:/.test(url) && !url.startsWith('http://localhost')) remote.push(url)
  })
  await page.getByTestId('new-meeting').click()
  await page.getByTestId('open-settings').click()
  await page.waitForTimeout(500)
  expect(remote).toEqual([])
})

test('copies notes as rich and plain text', async () => {
  const clipboardWorks = await app.evaluate(async ({ clipboard }) => {
    await clipboard.writeText('probe')
    return (await clipboard.readText()) === 'probe'
  })
  test.skip(!clipboardWorks, 'System clipboard is unavailable (e.g. sandboxed session)')

  await page.getByTestId('new-meeting').click()
  await page.getByTestId('meeting-title').fill('Sync')
  await page.getByTestId('notes-editor').click()
  await page.keyboard.type('Ship it')
  await page.getByTestId('copy-notes').click()
  await expect(page.getByTestId('copy-notes')).toHaveText('Copied')
  const clipboard = await app.evaluate(async ({ clipboard }) => {
    const [item] = await clipboard.read()
    return {
      text: await clipboard.readText(),
      html: await (await item.getType('text/html')).text(),
    }
  })
  expect(clipboard.text).toBe('Sync\n\nShip it')
  expect(clipboard.html).toContain('<h1>Sync</h1>')
})

test('custom templates can be created and chosen for a meeting', async () => {
  await page.getByTestId('open-settings').click()
  await page.getByTestId('new-template').click()
  const template = page.getByTestId('custom-template')
  await template.getByLabel('Template name').fill('Design review')
  await template.getByLabel('Template name').press('Tab')

  await page.getByTestId('new-meeting').click()
  const picker = page.getByLabel('Template')
  await picker.selectOption({ label: 'Design review' })
  await page.waitForTimeout(800)
  const templateId = await picker.inputValue()
  expect(templateId).toMatch(/^custom-/)
  const meetings = await page.evaluate(() => window.burrow.meetings.list())
  const saved = await page.evaluate((id) => window.burrow.meetings.get(id), meetings[0].id)
  expect(saved?.templateId).toBe(templateId)
})
