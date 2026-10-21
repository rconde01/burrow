<script lang="ts">
  import type { TranscriptSegment } from '../../../shared/types'
  import { formatClock } from '../lib/format'

  interface Props {
    segments: TranscriptSegment[]
    live: boolean
  }

  let { segments, live }: Props = $props()
  let list: HTMLDivElement

  const sorted = $derived([...segments].sort((a, b) => a.startMs - b.startMs || a.id - b.id))

  $effect(() => {
    void sorted.length
    // Follow the live transcript unless the user scrolled up.
    if (list && list.scrollHeight - list.scrollTop - list.clientHeight < 120) {
      queueMicrotask(() => list.scrollTo({ top: list.scrollHeight }))
    }
  })
</script>

<div class="transcript" bind:this={list} data-testid="transcript">
  {#each sorted as s (s.id)}
    <div class="line" class:me={s.speaker === 'me'}>
      <span class="who">{s.speaker === 'me' ? 'Me' : 'Them'}</span>
      <span class="when muted">{formatClock(s.startMs)}</span>
      <p>{s.text}</p>
    </div>
  {:else}
    <p class="muted empty">
      {live
        ? 'Listening… the transcript appears as people speak.'
        : 'No transcript yet. Start recording to capture one.'}
    </p>
  {/each}
</div>

<style>
  .transcript {
    height: 100%;
    overflow-y: auto;
    padding: 12px 16px;
  }
  .line {
    margin-bottom: 10px;
  }
  .who {
    font-weight: 600;
    font-size: 12px;
    margin-right: 6px;
  }
  .line.me .who {
    color: var(--accent);
  }
  .when {
    font-size: 12px;
  }
  p {
    margin: 2px 0 0;
  }
  .empty {
    margin-top: 24px;
    text-align: center;
  }
</style>
