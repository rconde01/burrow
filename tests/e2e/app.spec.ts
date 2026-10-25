import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { launchApp } from './launch'

let app: ElectronApplication
let page: Page
let userData: string

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'burrow-e2e-'))
  app = await launchApp({ BURROW_USER_DATA: userData })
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

  app = await launchApp({ BURROW_USER_DATA: userData })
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
  expect(clipboard.text).toBe('# Sync\n\nShip it\n')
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

test('stores notes as Markdown and exports them', async () => {
  await page.getByTestId('new-meeting').click()
  await page.getByTestId('meeting-title').fill('Planning')
  await page.getByTestId('notes-editor').click()
  // The editor's Markdown shortcuts: "## " makes a heading, "- " a list, "[ ] " a task.
  await page.keyboard.type('## Agenda')
  await page.keyboard.press('Enter')
  await page.keyboard.type('- Budget **Q3**')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Hiring')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.type('[ ] Send recap')
  await page.waitForTimeout(800)

  const id = (await page.evaluate(() => window.burrow.meetings.list()))[0].id
  const saved = await page.evaluate((meetingId) => window.burrow.meetings.get(meetingId), id)
  expect(saved?.notes).toBe('## Agenda\n\n- Budget **Q3**\n- Hiring\n\n- [ ] Send recap')
  await expect(page.getByTestId('notes-editor').locator('input[type=checkbox]')).toHaveCount(1)

  const file = join(userData, 'export.md')
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath })) as never
  }, file)
  await page.getByRole('button', { name: 'Export' }).click()
  await expect
    .poll(() => existsSync(file) && readFileSync(file, 'utf8'))
    .toBe('# Planning\n\n## Agenda\n\n- Budget **Q3**\n- Hiring\n\n- [ ] Send recap\n')
})

test('keeps meetings as Markdown files in a chosen notes folder', async () => {
  const root = join(userData, 'My notes')
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [folder] })) as never
  }, root)
  await page.getByTestId('open-settings').click()
  await page.getByTestId('choose-notes-folder').click()
  await expect(page.getByTestId('notes-folder')).toHaveText(root)

  await page.getByTestId('new-meeting').click()
  await page.getByTestId('meeting-title').fill('Design review')
  await page.getByTestId('notes-editor').click()
  await page.keyboard.type('Ship the new header')

  const now = new Date()
  const month = join(root, String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'))
  const list = (): string[] => (existsSync(month) ? readdirSync(month) : [])
  await expect
    .poll(list, { timeout: 10_000 })
    .toEqual([expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{4} Design review\.md$/)])
  await expect
    .poll(() => readFileSync(join(month, list()[0]), 'utf8'), { timeout: 10_000 })
    .toContain('# Design review\n\nShip the new header\n')

  await page.getByRole('button', { name: 'Delete' }).click()
  await expect.poll(list).toEqual([])
})
