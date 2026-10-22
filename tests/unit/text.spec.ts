import { expect, test } from '@playwright/test'
import { htmlToMarkdown, markdownToText, toFtsQuery } from '../../src/main/db'
import { fitTranscript, formatTranscript } from '../../src/main/prompts'
import { tidyMarkdown } from '../../src/shared/markdown'
import { cleanTranscript } from '../../src/renderer/src/lib/transcription/clean'
import { snippetToHtml } from '../../src/renderer/src/lib/format'

test('cleanTranscript strips sound tags and common hallucinations', () => {
  expect(cleanTranscript(' [BLANK_AUDIO] ')).toBe('')
  expect(cleanTranscript('Thank you.')).toBe('')
  expect(cleanTranscript('(laughs) So, the  roadmap [Music]')).toBe('So, the roadmap')
  expect(cleanTranscript('Thank you for the update on pricing.')).toBe(
    'Thank you for the update on pricing.',
  )
})

test('toFtsQuery prefix-matches each word and strips quotes', () => {
  expect(toFtsQuery('road "map  ')).toBe('"road"* "map"*')
  expect(toFtsQuery('   ')).toBe('')
})

test('htmlToMarkdown converts old TipTap HTML notes', () => {
  expect(
    htmlToMarkdown(
      '<h2>Plan</h2><p>A &amp; <strong>B</strong></p><ul><li><p>one</p></li><li><p><em>two</em></p></li></ul><ol><li><p>first</p></li><li><p>second</p></li></ol>',
    ),
  ).toBe('## Plan\n\nA & **B**\n\n- one\n- *two*\n\n1. first\n2. second')
})

test('markdownToText strips syntax for the search index', () => {
  expect(
    markdownToText(
      '## Action items\n- [ ] **Sam**: send the [email](https://x.test)\n1. `ship` it',
    ),
  ).toBe('Action items\nSam: send the email\nship it')
})

test('fitTranscript keeps the start and end of long transcripts', () => {
  const text = 'a'.repeat(1000) + 'MIDDLE' + 'z'.repeat(1000)
  const fitted = fitTranscript(text, 500)
  expect(fitted.length).toBeLessThanOrEqual(500)
  expect(fitted.startsWith('aaa')).toBe(true)
  expect(fitted.endsWith('zzz')).toBe(true)
  expect(fitted).not.toContain('MIDDLE')
  expect(fitTranscript('short', 500)).toBe('short')
})

test('formatTranscript labels speakers with timestamps', () => {
  const text = formatTranscript([
    { id: 1, meetingId: 'm', speaker: 'me', startMs: 5000, endMs: 6000, text: 'Hi' },
    { id: 2, meetingId: 'm', speaker: 'them', startMs: 65_000, endMs: 66_000, text: 'Hello' },
  ])
  expect(text).toBe('[0:05] Me: Hi\n[1:05] Them: Hello')
})

test('snippetToHtml escapes content but keeps match highlighting', () => {
  expect(snippetToHtml('<b>\u0001road\u0002map</b>')).toBe(
    '&#60;b&#62;<mark>road</mark>map&#60;/b&#62;',
  )
})

test('tidyMarkdown removes trailing spaces that would become hard line breaks', () => {
  expect(tidyMarkdown('## Points\n- one  \n- two\t\n\n')).toBe('## Points\n- one\n- two')
})
