<script lang="ts">
  import type { LlmStatusInfo } from '../../../shared/api'
  import { TEMPLATES } from '../../../shared/defaults'
  import type { DownloadProgress, ModelInfo, Settings, Template } from '../../../shared/types'
  import { formatBytes } from '../lib/format'
  import { describeAdapter } from '../lib/gpu'

  let settings = $state<Settings | null>(null)
  let models = $state<ModelInfo[]>([])
  let progress = $state<Record<string, DownloadProgress>>({})
  let gpu = $state('Checking…')
  let hasNvidia = $state(false)
  let llmStatus = $state<LlmStatusInfo | null>(null)
  let error = $state<string | null>(null)
  let folderError = $state<string | null>(null)

  async function refresh(): Promise<void> {
    const [s, m, l] = await Promise.all([
      window.burrow.settings.get(),
      window.burrow.models.list(),
      window.burrow.llm.status(),
    ])
    settings = s
    models = m
    llmStatus = l
    folderError = (await window.burrow.notesFolder.status()).error
  }

  async function chooseNotesFolder(): Promise<void> {
    settings = await window.burrow.notesFolder.choose()
    folderError = (await window.burrow.notesFolder.status()).error
  }

  async function detectGpu(): Promise<void> {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })
    hasNvidia = adapter?.info.vendor === 'nvidia'
    gpu = adapter
      ? `${describeAdapter(adapter)}${adapter.features.has('shader-f16') ? ' · fp16' : ''}`
      : 'WebGPU unavailable, transcription will use the CPU'
  }

  $effect(() => {
    void refresh()
    void detectGpu()
  })

  $effect(() =>
    window.burrow.models.onProgress((p) => {
      progress[p.modelId] = p
      if (p.done) {
        if (p.error) error = `${p.modelId}: ${p.error}`
        void refresh()
      }
    }),
  )

  async function update(patch: Partial<Settings>): Promise<void> {
    settings = await window.burrow.settings.update(patch)
  }

  async function importModel(id: string): Promise<void> {
    error = null
    try {
      if (await window.burrow.models.importFromFolder(id)) await refresh()
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
    }
  }

  async function removeModel(id: string): Promise<void> {
    await window.burrow.models.remove(id)
    await refresh()
  }

  const downloading = (id: string): boolean => !!progress[id] && !progress[id].done

  function saveTemplates(templates: Template[]): Promise<void> {
    return update({ customTemplates: templates })
  }

  function addTemplate(from?: Template): void {
    if (!settings) return
    const template: Template = {
      id: `custom-${crypto.randomUUID()}`,
      name: from ? `${from.name} (copy)` : 'New template',
      instructions:
        from?.instructions ??
        'Use these sections, skipping any that have no content:\n## Summary\n## Action items',
    }
    void saveTemplates([...$state.snapshot(settings.customTemplates), template])
  }

  function editTemplate(id: string, patch: Partial<Template>): void {
    if (!settings) return
    void saveTemplates(
      $state.snapshot(settings.customTemplates).map((t) => (t.id === id ? { ...t, ...patch } : t)),
    )
  }

  function deleteTemplate(id: string): void {
    if (!settings) return
    void saveTemplates($state.snapshot(settings.customTemplates).filter((t) => t.id !== id))
  }
</script>

{#snippet modelRow(model: ModelInfo, selected: boolean, select?: () => void)}
  <li class="model" class:selected data-testid="model-{model.id}">
    <label>
      {#if select}
        <input type="radio" checked={selected} onchange={select} disabled={!model.installed} />
      {/if}
      <span>
        <strong>{model.name}</strong>
        <span class="muted">· {formatBytes(model.sizeBytes)}</span>
        <br /><span class="muted">{model.description}</span>
      </span>
    </label>
    <div class="actions">
      {#if model.installed}
        <button class="ghost" onclick={() => removeModel(model.id)}>Remove</button>
      {:else if downloading(model.id)}
        <progress max={progress[model.id].totalBytes} value={progress[model.id].receivedBytes}
        ></progress>
        <button class="ghost" onclick={() => window.burrow.models.cancelDownload(model.id)}>
          Cancel
        </button>
      {:else}
        <button onclick={() => window.burrow.models.download(model.id)}>Download</button>
        <button
          class="ghost"
          onclick={() => importModel(model.id)}
          title="Install from files you downloaded elsewhere"
        >
          Import…
        </button>
      {/if}
    </div>
  </li>
{/snippet}

<div class="scroll">
  <section class="settings" data-testid="settings">
    <h1>Settings</h1>
    {#if error}<p class="error" role="alert">{error}</p>{/if}

    {#if settings}
      <h2>Transcription</h2>
      <p class="muted">Runs on your GPU with WebGPU: {gpu}</p>
      <ul>
        {#each models.filter((m) => m.kind === 'transcription') as model (model.id)}
          {@render modelRow(model, settings.transcriptionModelId === model.id, () =>
            update({ transcriptionModelId: model.id }),
          )}
        {/each}
      </ul>
      <div class="field">
        <label for="device">Device</label>
        <select
          id="device"
          value={settings.transcriptionDevice}
          onchange={(e) =>
            update({
              transcriptionDevice: e.currentTarget.value as Settings['transcriptionDevice'],
            })}
        >
          <option value="auto">Automatic (GPU when available)</option>
          <option value="webgpu">GPU (WebGPU)</option>
          <option value="wasm">CPU</option>
        </select>
      </div>
      <div class="field">
        <label>
          <input
            type="checkbox"
            checked={settings.captureSystemAudio}
            onchange={(e) => update({ captureSystemAudio: e.currentTarget.checked })}
          />
          Capture system audio (other participants)
        </label>
      </div>
      <div class="field">
        <label for="refine">After recording</label>
        <select
          id="refine"
          value={settings.refineTranscriptionModelId}
          onchange={(e) => update({ refineTranscriptionModelId: e.currentTarget.value })}
          data-testid="refine-model"
        >
          <option value="">Keep the live transcript</option>
          {#each models.filter((m) => m.kind === 'transcription' && m.id !== settings?.transcriptionModelId) as model (model.id)}
            <option value={model.id} disabled={!model.installed}>
              Re-transcribe with {model.name}{model.installed ? '' : ' (not downloaded)'}
            </option>
          {/each}
        </select>
      </div>
      <p class="muted hint">
        Re-transcribing uses a larger model on the recorded audio once the meeting ends, which is
        more accurate than live transcription. The audio is saved on this computer until then and
        deleted afterwards.
      </p>

      <h2>Notes folder</h2>
      <p class="muted">
        Also keep every meeting as a Markdown file in a folder, organised by year and month, e.g.
        <code>2026/10/2026-10-25 1430 Quarterly planning.md</code>. Files update as meetings change.
        Edits made to the files are not read back.
      </p>
      <div class="field">
        {#if settings.notesFolder}
          <code class="folder" data-testid="notes-folder">{settings.notesFolder}</code>
          <button class="ghost" onclick={chooseNotesFolder}>Change…</button>
          <button class="ghost" onclick={() => update({ notesFolder: '' })}>Stop saving</button>
        {:else}
          <button onclick={chooseNotesFolder} data-testid="choose-notes-folder">
            Choose folder…
          </button>
        {/if}
      </div>
      {#if settings.notesFolder}
        <div class="field">
          <label>
            <input
              type="checkbox"
              checked={settings.notesFolderTranscript}
              onchange={(e) => update({ notesFolderTranscript: e.currentTarget.checked })}
            />
            Include the transcript
          </label>
        </div>
      {/if}
      {#if folderError}<p class="error">Could not write to the folder: {folderError}</p>{/if}

      <h2>Templates</h2>
      <p class="muted">Templates tell the model how to structure enhanced notes.</p>
      <ul>
        {#each TEMPLATES as t (t.id)}
          <li class="template">
            <strong>{t.name}</strong>
            <span class="muted">Built in</span>
            <button class="ghost" onclick={() => addTemplate(t)}>Duplicate</button>
          </li>
        {/each}
        {#each settings.customTemplates as t (t.id)}
          <li class="template custom" data-testid="custom-template">
            <input
              value={t.name}
              aria-label="Template name"
              onchange={(e) => editTemplate(t.id, { name: e.currentTarget.value })}
            />
            <button class="ghost" onclick={() => deleteTemplate(t.id)}>Delete</button>
            <textarea
              rows="5"
              value={t.instructions}
              aria-label="Template instructions"
              onchange={(e) => editTemplate(t.id, { instructions: e.currentTarget.value })}
            ></textarea>
          </li>
        {/each}
      </ul>
      <button onclick={() => addTemplate()} data-testid="new-template">New template</button>

      <h2>Language model</h2>
      <div class="field">
        <label>
          <input
            type="radio"
            checked={settings.llmProvider === 'local'}
            onchange={() => update({ llmProvider: 'local' })}
          />
          Built in (llama.cpp)
        </label>
        <label>
          <input
            type="radio"
            checked={settings.llmProvider === 'openai-compatible'}
            onchange={() => update({ llmProvider: 'openai-compatible' })}
          />
          Local server (Ollama, LM Studio, …)
        </label>
      </div>

      {#if settings.llmProvider === 'local'}
        {#if llmStatus?.loadedModel}
          <p class="muted">
            Loaded: {llmStatus.loadedModel} ·
            {llmStatus.gpu && llmStatus.gpuLayers
              ? `GPU (${llmStatus.gpu}, ${llmStatus.gpuLayers} layers)`
              : 'CPU'} ·
            {llmStatus.contextSize.toLocaleString()} token context
          </p>
        {/if}
        <ul>
          {#each models.filter((m) => m.kind === 'llm') as model (model.id)}
            {@render modelRow(model, settings.localLlmModelId === model.id, () =>
              update({ localLlmModelId: model.id }),
            )}
          {/each}
        </ul>
        {#if models.some((m) => m.kind === 'runtime')}
          <h3>GPU acceleration</h3>
          {#if hasNvidia}
            <p class="muted">
              An NVIDIA GPU was detected. The CUDA runtime is usually faster than Vulkan.
            </p>
          {/if}
          <ul>
            {#each models.filter((m) => m.kind === 'runtime') as model (model.id)}
              {@render modelRow(model, false)}
            {/each}
          </ul>
        {/if}
      {:else}
        <div class="field">
          <label for="base-url">Server URL</label>
          <input
            id="base-url"
            value={settings.openAiBaseUrl}
            onchange={(e) => update({ openAiBaseUrl: e.currentTarget.value })}
          />
        </div>
        <div class="field">
          <label for="model-name">Model</label>
          <input
            id="model-name"
            value={settings.openAiModel}
            onchange={(e) => update({ openAiModel: e.currentTarget.value })}
          />
        </div>
        <p class="muted">
          Any OpenAI-compatible chat completions endpoint. Keep it on localhost to stay offline.
        </p>
      {/if}
    {/if}
  </section>
</div>

<style>
  .scroll {
    height: 100%;
    overflow-y: auto;
  }
  .settings {
    max-width: 760px;
    padding: 28px 48px 64px;
  }
  h1 {
    font-size: 24px;
    margin: 0 0 8px;
  }
  h3 {
    font-size: 14px;
    margin: 20px 0 4px;
  }
  h2 {
    font-size: 16px;
    margin: 28px 0 6px;
  }
  ul {
    list-style: none;
    padding: 0;
    margin: 8px 0;
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }
  .model {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 12px;
  }
  .model + .model {
    border-top: 1px solid var(--border);
  }
  .model label {
    display: flex;
    gap: 10px;
    align-items: flex-start;
    flex: 1;
  }
  .model input {
    margin-top: 4px;
  }
  .actions {
    display: flex;
    gap: 4px;
    align-items: center;
  }
  progress {
    width: 120px;
  }
  .field {
    display: flex;
    gap: 16px;
    align-items: center;
    margin: 8px 0;
  }
  .field label[for] {
    width: 110px;
  }
  .folder {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .hint {
    font-size: 13px;
    margin: 0 0 8px;
  }
  .field input:not([type]) {
    flex: 1;
  }
  .template {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 8px 12px;
  }
  .template + .template {
    border-top: 1px solid var(--border);
  }
  .template .muted {
    flex: 1;
  }
  .template.custom input {
    flex: 1;
  }
  .template textarea {
    width: 100%;
    font-family: ui-monospace, monospace;
    font-size: 13px;
  }
  .error {
    color: var(--danger);
  }
</style>
