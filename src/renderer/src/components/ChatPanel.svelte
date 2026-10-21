<script lang="ts">
  import type { ChatMessage } from '../../../shared/types'
  import { renderMarkdown } from '../lib/markdown'

  interface Props {
    meetingId: string
  }

  let { meetingId }: Props = $props()

  let messages = $state<ChatMessage[]>([])
  let input = $state('')
  let requestId = $state<string | null>(null)
  let error = $state<string | null>(null)
  let list: HTMLDivElement

  $effect(() => {
    void meetingId
    messages = []
    error = null
  })

  $effect(() =>
    window.burrow.llm.onChunk((chunk) => {
      if (chunk.requestId !== requestId) return
      const last = messages.at(-1)
      if (chunk.text && last?.role === 'assistant') last.content += chunk.text
      if (chunk.error) error = chunk.error
      if (chunk.done) requestId = null
      queueMicrotask(() => list?.scrollTo({ top: list.scrollHeight }))
    }),
  )

  async function send(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    const question = input.trim()
    if (!question || requestId) return
    input = ''
    error = null
    messages.push({ role: 'user', content: question })
    const history = $state.snapshot(messages)
    messages.push({ role: 'assistant', content: '' })
    try {
      requestId = await window.burrow.llm.chat(meetingId, history)
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
      messages.pop()
    }
  }
</script>

<div class="chat">
  <div class="messages" bind:this={list}>
    {#each messages as m, i (i)}
      <div class="message {m.role}">
        {#if m.role === 'assistant'}
          <!-- eslint-disable-next-line svelte/no-at-html-tags -- renderMarkdown escapes raw HTML -->
          <div class="prose">{@html renderMarkdown(m.content || '…')}</div>
        {:else}
          {m.content}
        {/if}
      </div>
    {:else}
      <p class="muted hint">
        Ask anything about this meeting, e.g. “What did we decide?” or “Draft a follow-up email.”
      </p>
    {/each}
    {#if error}<p class="error">{error}</p>{/if}
  </div>
  <form onsubmit={send}>
    <input bind:value={input} placeholder="Ask about this meeting" data-testid="chat-input" />
    {#if requestId}
      <button type="button" onclick={() => requestId && window.burrow.llm.cancel(requestId)}
        >Stop</button
      >
    {:else}
      <button class="primary" type="submit" disabled={!input.trim()}>Ask</button>
    {/if}
  </form>
</div>

<style>
  .chat {
    display: flex;
    flex-direction: column;
    height: 100%;
  }
  .messages {
    flex: 1;
    overflow-y: auto;
    padding: 12px 16px;
  }
  .message {
    margin-bottom: 12px;
  }
  .message.user {
    background: var(--bg-hover);
    border-radius: var(--radius);
    padding: 6px 10px;
    margin-left: 24px;
  }
  .message .prose {
    font-size: 14px;
  }
  .hint {
    margin-top: 24px;
    text-align: center;
  }
  .error {
    color: var(--danger);
  }
  form {
    display: flex;
    gap: 6px;
    padding: 8px;
    border-top: 1px solid var(--border);
  }
  input {
    flex: 1;
  }
</style>
