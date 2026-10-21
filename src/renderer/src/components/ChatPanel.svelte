<script lang="ts">
  import type { ChatMessage } from '../../../shared/types'
  import { streamLlm, type LlmStream } from '../lib/llm'
  import { renderMarkdown } from '../lib/markdown'

  interface Props {
    meetingId: string
  }

  let { meetingId }: Props = $props()

  let messages = $state<ChatMessage[]>([])
  let input = $state('')
  /** True from sending a question until its answer finishes. */
  let busy = $state(false)
  let stream: LlmStream | undefined
  let error = $state<string | null>(null)
  let list: HTMLDivElement

  $effect(() => {
    void meetingId
    messages = []
    error = null
  })

  async function send(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    const question = input.trim()
    if (!question || busy) return
    busy = true
    input = ''
    error = null
    messages.push({ role: 'user', content: question })
    const history = $state.snapshot(messages)
    messages.push({ role: 'assistant', content: '' })
    const answer = messages.at(-1)!
    try {
      stream = await streamLlm(
        () => window.burrow.llm.chat(meetingId, history),
        (chunk) => {
          if (chunk.text) answer.content += chunk.text
          if (chunk.error) error = chunk.error
          if (chunk.done) busy = false
          queueMicrotask(() => list?.scrollTo({ top: list.scrollHeight }))
        },
      )
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
      messages.pop()
      busy = false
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
    {#if busy}
      <button type="button" onclick={() => stream?.cancel()}>Stop</button>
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
