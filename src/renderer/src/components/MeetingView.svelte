<script lang="ts">
  import type { AudioSession, Meeting, Template, TranscriptSegment } from '../../../shared/types'
  import { tidyMarkdown } from '../../../shared/markdown'
  import { escapeHtml, formatClock } from '../lib/format'
  import { streamLlm } from '../lib/llm'
  import { recording } from '../lib/recording.svelte'
  import ChatPanel from './ChatPanel.svelte'
  import Editor from './Editor.svelte'
  import TranscriptPanel from './TranscriptPanel.svelte'

  interface Props {
    meetingId: string
    /** Called after the meeting's title or content changes, so the list can refresh. */
    onchanged: () => void
    ondeleted: () => void
  }

  let { meetingId, onchanged, ondeleted }: Props = $props()

  let meeting = $state<Meeting | null>(null)
  let transcript = $state<TranscriptSegment[]>([])
  let templates = $state<Template[]>([])
  let view = $state<'notes' | 'enhanced'>('notes')
  let panel = $state<'transcript' | 'chat' | null>(null)
  let enhancing = $state(false)
  let streamed = $state('')
  let error = $state<string | null>(null)

  let savedAudio = $state<AudioSession[]>([])

  const refiningHere = $derived(
    recording.status === 'refining' && recording.meetingId === meetingId,
  )
  const isRecordingHere = $derived(recording.meetingId === meetingId && !refiningHere)
  // Refining another meeting does not block recording: starting stops it, keeping its audio.
  const busyElsewhere = $derived(
    recording.status !== 'idle' && recording.status !== 'refining' && !isRecordingHere,
  )

  async function load(id: string): Promise<void> {
    const [m, t] = await Promise.all([
      window.burrow.meetings.get(id),
      window.burrow.transcript.list(id),
    ])
    if (id !== meetingId) return
    meeting = m
    transcript = t
    view = m?.enhancedNotes ? 'enhanced' : 'notes'
    error = null
  }

  $effect(() => {
    void load(meetingId)
  })

  $effect(() => {
    void window.burrow.templates.list().then((t) => (templates = t))
  })

  $effect(() =>
    recording.onSegment((segment) => {
      if (segment.meetingId === meetingId) transcript.push(segment)
    }),
  )

  $effect(() =>
    recording.onTranscriptReplaced((id) => {
      if (id === meetingId)
        void window.burrow.transcript.list(id).then((t) => id === meetingId && (transcript = t))
    }),
  )

  // Audio is saved while recording and deleted once refined, so check again as that changes.
  $effect(() => {
    void recording.status
    const id = meetingId
    void window.burrow.audio.sessions(id).then((a) => {
      if (id === meetingId) savedAudio = a
    })
  })

  async function improveTranscript(): Promise<void> {
    await recording.refine(meetingId, await window.burrow.settings.get())
  }

  async function discardAudio(): Promise<void> {
    await window.burrow.audio.discard(meetingId)
    savedAudio = []
  }

  $effect(() =>
    window.burrow.meetings.onChanged((id) => {
      if (id !== meetingId || !meeting) return
      // Pick up the saved notes and generated title without clobbering the user's edits.
      void window.burrow.meetings.get(id).then((m) => {
        if (m && meeting) {
          meeting.enhancedNotes = m.enhancedNotes
          meeting.title = m.title
        }
        onchanged()
      })
    }),
  )

  type Patch = Partial<Pick<Meeting, 'title' | 'notes' | 'enhancedNotes' | 'templateId'>>
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  let unsaved: Patch = {}

  function save(patch: Patch): void {
    if (!meeting) return
    Object.assign(meeting, patch)
    unsaved = { ...unsaved, ...patch }
    clearTimeout(saveTimer)
    saveTimer = setTimeout(flush, 400)
  }

  async function flush(): Promise<void> {
    clearTimeout(saveTimer)
    if (!meeting || !Object.keys(unsaved).length) return
    const patch = unsaved
    unsaved = {}
    await window.burrow.meetings.update(meeting.id, patch)
    if ('title' in patch) onchanged()
  }

  // Save edits before switching to another meeting.
  $effect(() => {
    void meetingId
    return () => void flush()
  })

  async function toggleRecording(): Promise<void> {
    if (isRecordingHere) {
      recording.stop()
      return
    }
    const settings = await window.burrow.settings.get()
    panel ??= 'transcript'
    await recording.start(meetingId, settings, $state.snapshot(transcript))
    onchanged()
  }

  async function enhance(): Promise<void> {
    if (!meeting || enhancing) return
    enhancing = true
    await flush()
    error = null
    streamed = ''
    view = 'enhanced'
    const target = meeting
    try {
      await streamLlm(
        () => window.burrow.llm.enhance(target.id),
        (chunk) => {
          if (chunk.text) streamed += chunk.text
          if (chunk.error) error = chunk.error
          if (chunk.done) {
            // Show the result straight away; the saved copy arrives via onChanged.
            if (!chunk.error && streamed.trim()) target.enhancedNotes = tidyMarkdown(streamed)
            else if (!target.enhancedNotes) view = 'notes'
            enhancing = false
          }
        },
      )
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
      enhancing = false
      view = meeting.enhancedNotes ? 'enhanced' : 'notes'
    }
  }

  let copied = $state(false)
  let editor: Editor | undefined = $state()

  /** The visible notes as a Markdown document with the title as its heading. */
  function visibleMarkdown(): { title: string; markdown: string } {
    const title = meeting?.title || 'Untitled meeting'
    const body = (view === 'notes' ? meeting?.notes : meeting?.enhancedNotes) ?? ''
    return { title, markdown: `# ${title}\n\n${body.trim()}\n` }
  }

  /** Copies the visible notes as Markdown text, with HTML for apps that paste rich text. */
  async function copyNotes(): Promise<void> {
    if (!meeting || !editor) return
    const { title, markdown } = visibleMarkdown()
    await window.burrow.copy(`<h1>${escapeHtml(title)}</h1>${editor.getHTML()}`, markdown)
    copied = true
    setTimeout(() => (copied = false), 1500)
  }

  async function exportNotes(): Promise<void> {
    if (!meeting) return
    const { title, markdown } = visibleMarkdown()
    const suffix = view === 'enhanced' ? '' : ' (my notes)'
    await window.burrow.saveMarkdown(`${title}${suffix}.md`, markdown)
  }

  async function remove(): Promise<void> {
    if (!meeting || isRecordingHere) return
    await window.burrow.meetings.delete(meeting.id)
    ondeleted()
  }

  const enhancedMarkdown = $derived(enhancing ? streamed : (meeting?.enhancedNotes ?? ''))
</script>

{#if meeting}
  <section class="meeting">
    <div class="main">
      <header>
        <input
          class="title"
          placeholder="Untitled meeting"
          value={meeting.title}
          oninput={(e) => save({ title: e.currentTarget.value })}
          data-testid="meeting-title"
        />
        <div class="meta">
          <span class="muted date">
            {new Date(meeting.createdAt).toLocaleString(undefined, {
              month: 'short',
              day: 'numeric',
              hour: 'numeric',
              minute: '2-digit',
            })}
          </span>
          <select
            value={meeting.templateId}
            onchange={(e) => save({ templateId: e.currentTarget.value })}
            aria-label="Template"
          >
            {#each templates as t (t.id)}
              <option value={t.id}>{t.name}</option>
            {/each}
          </select>
          {#if meeting.enhancedNotes || enhancing}
            <div class="tabs" role="tablist">
              <button
                class="ghost"
                class:active={view === 'notes'}
                role="tab"
                aria-selected={view === 'notes'}
                onclick={() => (view = 'notes')}>My notes</button
              >
              <button
                class="ghost"
                class:active={view === 'enhanced'}
                role="tab"
                aria-selected={view === 'enhanced'}
                onclick={() => (view = 'enhanced')}>Enhanced</button
              >
            </div>
          {/if}
          <span class="actions">
            <button class="ghost" onclick={copyNotes} data-testid="copy-notes">
              {copied ? 'Copied' : 'Copy'}
            </button>
            <button class="ghost" onclick={exportNotes} title="Save as a Markdown file">
              Export
            </button>
            <button class="ghost muted" onclick={remove} disabled={isRecordingHere}>Delete</button>
          </span>
        </div>
      </header>

      {#if error}<p class="error" role="alert">{error}</p>{/if}

      <div class="body">
        {#key `${meeting.id}:${view}`}
          {#if view === 'notes'}
            <Editor
              bind:this={editor}
              content={meeting.notes}
              placeholder="Write notes… Burrow will flesh them out from the transcript."
              onchange={(markdown) => save({ notes: markdown })}
              testId="notes-editor"
            />
          {:else}
            <Editor
              bind:this={editor}
              content={enhancedMarkdown}
              editable={!enhancing}
              onchange={(markdown) => save({ enhancedNotes: markdown })}
              testId="enhanced-editor"
            />
          {/if}
        {/key}
      </div>

      <footer class="bar">
        <button
          class="record"
          class:active={isRecordingHere}
          onclick={toggleRecording}
          disabled={busyElsewhere ||
            (isRecordingHere &&
              (recording.status === 'loading-model' || recording.status === 'finishing'))}
          data-testid="record"
        >
          <span class="dot"></span>
          {#if !isRecordingHere}
            {busyElsewhere
              ? 'Recording another meeting'
              : transcript.length
                ? 'Resume'
                : 'Start recording'}
          {:else if recording.status === 'loading-model'}
            Loading model {Math.round(recording.loadProgress * 100)}%
          {:else if recording.status === 'finishing'}
            Finishing transcript…
          {:else}
            Stop · {formatClock(recording.elapsedMs)}
          {/if}
        </button>
        {#if isRecordingHere && recording.status === 'recording'}
          <div class="levels" aria-hidden="true">
            <span class="level" style:--level={recording.levels.me} title="Me"></span>
            <span class="level them" style:--level={recording.levels.them} title="Them"></span>
          </div>
        {/if}
        <span class="spacer"></span>
        <button
          class="ghost"
          class:active={panel === 'transcript'}
          onclick={() => (panel = panel === 'transcript' ? null : 'transcript')}
        >
          Transcript
        </button>
        <button
          class="ghost"
          class:active={panel === 'chat'}
          onclick={() => (panel = panel === 'chat' ? null : 'chat')}
        >
          Ask
        </button>
        <button
          class="primary"
          onclick={enhance}
          disabled={enhancing ||
            isRecordingHere ||
            refiningHere ||
            (!transcript.length && !meeting.notes)}
          title={refiningHere ? 'Waiting for the improved transcript' : undefined}
          data-testid="enhance"
        >
          {enhancing ? 'Enhancing…' : meeting.enhancedNotes ? 'Regenerate' : 'Enhance notes'}
        </button>
      </footer>
      {#if refiningHere}
        <div class="refine" data-testid="refine-status">
          <span>
            Improving the transcript with {recording.refineModel}�
            {Math.round(recording.refineProgress * 100)}%
          </span>
          <progress max="1" value={recording.refineProgress}></progress>
          <button class="ghost" onclick={() => recording.stopRefining()}>Skip</button>
        </div>
      {:else if savedAudio.length && !isRecordingHere}
        <div class="refine" data-testid="saved-audio">
          <span class="muted">This meeting's audio is saved but not yet re-transcribed.</span>
          <button onclick={improveTranscript} disabled={recording.status !== 'idle'}>
            Improve transcript
          </button>
          <button class="ghost" onclick={discardAudio}>Delete audio</button>
        </div>
      {/if}
      {#if isRecordingHere && (recording.warnings.length || recording.error)}
        <div class="warnings">
          {#each recording.warnings as w (w)}<p class="muted">{w}</p>{/each}
          {#if recording.error}<p class="error">{recording.error}</p>{/if}
        </div>
      {:else if recording.error && !recording.meetingId}
        <div class="warnings"><p class="error">{recording.error}</p></div>
      {/if}
    </div>

    {#if panel}
      <aside class="panel">
        <div class="panel-header">
          <strong>{panel === 'transcript' ? 'Transcript' : 'Ask'}</strong>
          {#if panel === 'transcript' && isRecordingHere && recording.device}
            <span class="muted device" title={recording.device.adapter ?? 'CPU'}>
              {recording.device.device === 'webgpu' ? `GPU · ${recording.device.adapter}` : 'CPU'}
            </span>
          {/if}
          <button class="ghost" onclick={() => (panel = null)} aria-label="Close panel">✕</button>
        </div>
        {#if panel === 'transcript'}
          <TranscriptPanel segments={transcript} live={isRecordingHere} />
        {:else}
          <ChatPanel {meetingId} />
        {/if}
      </aside>
    {/if}
  </section>
{/if}

<style>
  .meeting {
    display: flex;
    height: 100%;
    min-width: 0;
  }
  .main {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  header {
    padding: 28px 48px 8px;
  }
  .title {
    width: 100%;
    font-size: 26px;
    font-weight: 600;
    border: none;
    background: transparent;
    padding: 0;
  }
  .title:focus {
    outline: none;
  }
  .meta {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-top: 6px;
  }
  .date {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .meta select {
    padding: 2px 6px;
  }
  .tabs {
    display: flex;
    background: var(--bg-sidebar);
    border-radius: var(--radius);
    padding: 2px;
  }
  .tabs button {
    padding: 2px 10px;
  }
  .tabs button.active {
    background: var(--bg-elevated);
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.08);
  }
  .actions {
    display: flex;
    margin-left: auto;
    white-space: nowrap;
  }
  .body {
    flex: 1;
    overflow-y: auto;
    padding: 8px 48px;
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0 24px 16px;
    padding: 8px;
    background: var(--bg-elevated);
    border: 1px solid var(--border);
    border-radius: 12px;
    box-shadow: var(--shadow);
  }
  .bar button.active {
    background: var(--bg-hover);
  }
  .record {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .record .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--danger);
  }
  /*
   * Blink in two steps rather than fading: a continuously animating element makes Chromium
   * composite every frame, which slowed WebGPU transcription about 9x on an AMD iGPU.
   */
  .record.active .dot {
    animation: pulse 1.4s steps(1) infinite;
  }
  @keyframes pulse {
    50% {
      opacity: 0.35;
    }
  }
  .levels {
    display: flex;
    gap: 3px;
    align-items: flex-end;
    height: 20px;
  }
  .level {
    width: 5px;
    height: calc(4px + var(--level) * 16px);
    background: var(--accent);
    border-radius: 2px;
    /* No transition, for the same reason as the record dot. */
  }
  .level.them {
    background: var(--text-muted);
  }
  .spacer {
    flex: 1;
  }
  .refine {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: -8px 32px 12px;
    font-size: 13px;
  }
  .refine span {
    flex: 1;
  }
  .refine progress {
    width: 120px;
  }
  .warnings {
    margin: -8px 32px 12px;
    font-size: 12px;
  }
  .warnings p {
    margin: 2px 0;
  }
  .error {
    color: var(--danger);
    margin: 4px 48px;
  }
  .warnings .error {
    margin: 2px 0;
  }
  .panel {
    width: 360px;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    border-left: 1px solid var(--border);
    background: var(--bg-elevated);
    min-height: 0;
  }
  .panel > :global(:last-child) {
    flex: 1;
    min-height: 0;
  }
  .panel-header {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 8px 8px 16px;
    border-bottom: 1px solid var(--border);
  }
  .panel-header button {
    margin-left: auto;
  }
  .device {
    font-size: 12px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
