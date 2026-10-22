<script lang="ts">
  import type { MeetingSummary } from '../../../shared/types'
  import { dayLabel, snippetToHtml } from '../lib/format'
  import { recording } from '../lib/recording.svelte'

  interface Props {
    selectedId: string | null
    /** Bump to reload the list. */
    version: number
    onselect: (id: string) => void
    onnew: () => void
    onsettings: () => void
  }

  let { selectedId, version, onselect, onnew, onsettings }: Props = $props()

  let query = $state('')
  let meetings = $state<MeetingSummary[]>([])

  $effect(() => {
    void version
    const q = query
    const timer = setTimeout(async () => {
      meetings = await window.burrow.meetings.list(q.trim() || undefined)
    }, 120)
    return () => clearTimeout(timer)
  })

  const groups = $derived.by(() => {
    if (query.trim()) return [{ label: 'Results', items: meetings }]
    // Meetings arrive newest first, so each day's group is contiguous.
    const result: { label: string; items: MeetingSummary[] }[] = []
    for (const m of meetings) {
      const label = dayLabel(m.createdAt)
      if (result.at(-1)?.label === label) result.at(-1)!.items.push(m)
      else result.push({ label, items: [m] })
    }
    return result
  })
</script>

<aside class="sidebar">
  <div class="top">
    <span class="brand">Burrow</span>
    <button class="primary" onclick={onnew} data-testid="new-meeting">New note</button>
  </div>
  <input
    class="search"
    type="search"
    placeholder="Search notes and transcripts"
    bind:value={query}
  />

  <nav class="list" data-testid="meeting-list">
    {#each groups as group (group.label)}
      <div class="group-label muted">{group.label}</div>
      {#each group.items as m (m.id)}
        <button
          class="item ghost"
          class:selected={m.id === selectedId}
          onclick={() => onselect(m.id)}
        >
          <span class="title">
            {#if recording.meetingId === m.id && recording.status !== 'refining'}<span
                class="rec-dot"
                title="Recording"
              ></span>{/if}
            {m.title || 'Untitled'}
          </span>
          {#if m.snippet}
            <!-- eslint-disable-next-line svelte/no-at-html-tags -- snippetToHtml escapes its input -->
            <span class="snippet muted">{@html snippetToHtml(m.snippet)}</span>
          {:else}
            <span class="time muted">
              {new Date(m.createdAt).toLocaleTimeString(undefined, {
                hour: 'numeric',
                minute: '2-digit',
              })}
            </span>
          {/if}
        </button>
      {/each}
    {:else}
      <p class="empty muted">{query ? 'No matches' : 'No notes yet'}</p>
    {/each}
  </nav>

  <div class="bottom">
    <button class="ghost" onclick={onsettings} data-testid="open-settings">Settings</button>
    <span class="muted local">Local only</span>
  </div>
</aside>

<style>
  .sidebar {
    width: 260px;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg-sidebar);
    border-right: 1px solid var(--border);
    padding: 12px 8px;
    gap: 8px;
  }
  .top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 4px;
    /* Room for the macOS traffic lights. */
    padding-top: var(--titlebar-inset, 0);
  }
  .brand {
    font-weight: 600;
    font-size: 15px;
  }
  .search {
    margin: 0 4px;
  }
  .list {
    flex: 1;
    overflow-y: auto;
  }
  .group-label {
    font-size: 12px;
    padding: 12px 8px 4px;
  }
  .item {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    width: 100%;
    text-align: left;
    padding: 6px 8px;
  }
  .item.selected {
    background: var(--bg-hover);
  }
  .title {
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 100%;
  }
  .snippet,
  .time {
    font-size: 12px;
  }
  .snippet {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .rec-dot {
    display: inline-block;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--danger);
    margin-right: 4px;
  }
  .empty {
    padding: 8px;
  }
  .bottom {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 4px;
  }
  .local {
    font-size: 12px;
  }
</style>
