<script lang="ts">
  import { Editor } from '@tiptap/core'
  import { TaskItem, TaskList } from '@tiptap/extension-list'
  import Placeholder from '@tiptap/extension-placeholder'
  import { Markdown } from '@tiptap/markdown'
  import StarterKit from '@tiptap/starter-kit'
  import { onMount } from 'svelte'

  interface Props {
    /**
     * Markdown. The initial value is loaded once; later changes are applied only while the editor
     * is read-only (e.g. while enhanced notes stream in).
     */
    content: string
    editable?: boolean
    placeholder?: string
    /** Called with the document as Markdown after each edit. */
    onchange?: (markdown: string) => void
    testId?: string
  }

  let { content, editable = true, placeholder = '', onchange, testId }: Props = $props()

  let element: HTMLDivElement
  let editor: Editor | undefined
  /** The Markdown last loaded or emitted, to skip redundant setContent calls. */
  let current = ''

  onMount(() => {
    current = content
    editor = new Editor({
      element,
      extensions: [
        StarterKit,
        TaskList,
        TaskItem.configure({ nested: true }),
        Placeholder.configure({ placeholder }),
        Markdown,
      ],
      content,
      contentType: 'markdown',
      editable,
      editorProps: {
        attributes: { class: 'prose', ...(testId ? { 'data-testid': testId } : {}) },
      },
      onUpdate: ({ editor }) => {
        current = editor.getMarkdown().trimEnd()
        onchange?.(current)
      },
    })
    return () => editor?.destroy()
  })

  $effect(() => {
    // Without emitUpdate=false, TipTap reports an update, which would save unchanged content.
    editor?.setEditable(editable, false)
  })

  $effect(() => {
    // Push external content in when the user is not the one editing it.
    if (editor && !editable && content !== current) {
      current = content
      editor.commands.setContent(content, { contentType: 'markdown', emitUpdate: false })
    }
  })

  /** The rendered document, for copying as rich text. */
  export function getHTML(): string {
    return editor?.getHTML() ?? ''
  }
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
