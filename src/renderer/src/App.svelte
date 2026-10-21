<script lang="ts">
  import MeetingView from './components/MeetingView.svelte'
  import SettingsView from './components/SettingsView.svelte'
  import Sidebar from './components/Sidebar.svelte'
  import { recording } from './lib/recording.svelte'

  let selectedId = $state<string | null>(null)
  let showSettings = $state(false)
  let listVersion = $state(0)

  const refreshList = (): void => {
    listVersion++
  }

  async function newMeeting(): Promise<void> {
    const meeting = await window.burrow.meetings.create()
    selectedId = meeting.id
    showSettings = false
    refreshList()
  }

  // Open the most recent meeting on launch, and get the transcriber ready.
  $effect(() => {
    void window.burrow.meetings.list().then((list) => {
      selectedId ??= list[0]?.id ?? null
    })
    void window.burrow.settings.get().then((settings) => recording.preload(settings))
  })
</script>

<div class="app" style:--titlebar-inset={window.burrow.platform === 'darwin' ? '24px' : '0'}>
  <Sidebar
    {selectedId}
    version={listVersion}
    onselect={(id) => {
      selectedId = id
      showSettings = false
    }}
    onnew={newMeeting}
    onsettings={() => (showSettings = true)}
  />
  <main>
    {#if showSettings}
      <SettingsView />
    {:else if selectedId}
      {#key selectedId}
        <MeetingView
          meetingId={selectedId}
          onchanged={refreshList}
          ondeleted={() => {
            selectedId = null
            refreshList()
          }}
        />
      {/key}
    {:else}
      <div class="empty">
        <h1>Welcome to Burrow</h1>
        <p class="muted">
          Private meeting notes. Audio, transcripts and AI all stay on this computer.
        </p>
        <button class="primary" onclick={newMeeting}>New note</button>
      </div>
    {/if}
  </main>
</div>

<style>
  .app {
    display: flex;
    height: 100%;
  }
  main {
    flex: 1;
    min-width: 0;
    height: 100%;
  }
  .empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    height: 100%;
    gap: 8px;
  }
  .empty h1 {
    margin: 0;
    font-size: 22px;
  }
</style>
