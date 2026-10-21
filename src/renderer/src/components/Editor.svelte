<script lang="ts">
  import { Editor } from '@tiptap/core'
  import Placeholder from '@tiptap/extension-placeholder'
  import StarterKit from '@tiptap/starter-kit'
  import { onMount } from 'svelte'

  interface Props {
    /** Initial HTML. Later changes are applied only while the editor is read-only (streaming). */
    content: string
    editable?: boolean
    placeholder?: string
    onchange?: (html: string) => void
    testId?: string
  }

  let { content, editable = true, placeholder = '', onchange, testId }: Props = $props()

  let element: HTMLDivElement
  let editor: Editor | undefined

  onMount(() => {
    editor = new Editor({
      element,
      extensions: [StarterKit, Placeholder.configure({ placeholder })],
      content,
      editable,
      editorProps: { attributes: { class: 'prose', ...(testId ? { 'data-testid': testId } : {}) } },
      onUpdate: ({ editor }) => onchange?.(editor.getHTML()),
    })
    return () => editor?.destroy()
  })

  $effect(() => {
    // Without emitUpdate=false, TipTap reports an update, which would save unchanged content.
    editor?.setEditable(editable, false)
  })

  $effect(() => {
    // Push external content in when the user is not the one editing it.
    if (editor && !editable && content !== editor.getHTML()) {
      editor.commands.setContent(content, { emitUpdate: false })
    }
  })
</script>

<div class="editor" bind:this={element}></div>

<style>
  .editor {
    height: 100%;
  }
  .editor :global(.ProseMirror) {
    min-height: 100%;
    padding-bottom: 120px;
  }
</style>
