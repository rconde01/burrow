/**
 * Cleans up model-written Markdown. Models often end lines with two spaces, which Markdown
 * treats as hard line breaks.
 */
export function tidyMarkdown(text: string): string {
  return text.replace(/[ \t]+$/gm, '').trim()
}
