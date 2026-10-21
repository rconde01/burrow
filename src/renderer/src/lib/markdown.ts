import { Marked } from 'marked'
import { escapeHtml } from './format'

// LLM output can echo text from the transcript, so raw HTML in it is shown as text.
const marked = new Marked({
  gfm: true,
  breaks: false,
  renderer: {
    html: ({ text }) => escapeHtml(text),
  },
})

export function renderMarkdown(text: string): string {
  return marked.parse(text, { async: false })
}
