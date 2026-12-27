// Builds the field's TipTap editor, on a join's copy of the text or alone on the field's model, keeping the focus and caret when it is built again.
import { Placeholder } from '@tiptap/extensions'
import { Collaboration } from '@tiptap/extension-collaboration'
import { CollaborationCaret } from '@tiptap/extension-collaboration-caret'
import { Editor } from '@tiptap/vue-3'
import type { Extensions } from '@tiptap/core'
import { getSchema } from '@tiptap/core'
import { yUndoPluginKey, yXmlFragmentToProseMirrorRootNode } from '@tiptap/y-tiptap'
import type * as Y from 'yjs'
import { nextTick, ref, shallowRef, watch } from 'vue'
import type { Ref } from 'vue'
import type { Join } from '../co-editing/contracts'
import { parseOptions, textExtensions } from './extensions'
import { inputLock } from './input-lock'
import { besideClicked, caretIn, focusTaken } from './focus-keep'
import type { Caret } from './focus-keep'
import type { HeldKeys } from './held-keys'
import { textOfNode } from './held-text'
import { applyRemoteContent } from './remote-content'
import type { CaretUser, caretFor } from './caret'

export interface EditorDeps {
  html: Ref<string | null | undefined>
  site: { extensions: Extensions, toStoredHtml: (html: string) => string }
  classes: () => string
  editable: () => boolean
  locked: () => boolean
  shownLocked: () => boolean
  user: () => CaretUser
  carets: ReturnType<typeof caretFor>
}

export function useEditorBuild({ html, site, classes, editable, locked, shownLocked, user, carets }: EditorDeps) {
  const editor = shallowRef<Editor>()
  const editorKey = ref(0)
  const builtOn = shallowRef<Join>()
  const textSchema = getSchema([...textExtensions(true), ...site.extensions])
  const aloneExtensions = [...textExtensions(false), ...site.extensions]

  function element() {
    try {
      return editor.value?.view.dom
    }
    catch {
      return undefined
    }
  }

  function live() {
    return editor.value?.isDestroyed === false ? editor.value : undefined
  }

  function extensions(join: Join | undefined): Extensions {
    return [
      ...textExtensions(!!join, [Placeholder.configure({ placeholder: 'Write something …', emptyEditorClass: 'is-editor-empty' })]),
      ...(join ? [Collaboration.configure({ document: join.doc })] : []),
      ...(join?.provider.awareness ? [CollaborationCaret.configure({ provider: join.provider, user: user(), render: carets.render, selectionRender: carets.selectionRender })] : []),
      ...site.extensions,
      inputLock(locked, shownLocked),
    ]
  }

  function place(made: Editor, caret: Caret) {
    const size = made.state.doc.content.size
    made.isDestroyed || !caret || made.commands.setTextSelection({ from: Math.min(caret.from, size), to: Math.min(caret.to, size) })
  }

  function settle(made: Editor, caret: Caret, focus: boolean) {
    if (made.isDestroyed || (focus && focusTaken(made.view.dom))) {
      return
    }
    place(made, caret)
    focus && made.view.focus()
  }

  function build(join?: Join, wantsFocus = false, keys?: HeldKeys) {
    const previous = live()
    const focus = (wantsFocus || !!previous?.view.hasFocus()) && !focusTaken(element()) && !besideClicked(element())
    const caret = (focus ? caretIn(previous) : undefined) ?? (previous && { from: previous.state.selection.from, to: previous.state.selection.to })
    let rendered = !join
    builtOn.value = join
    const made = new Editor({
      ...(join ? {} : { content: html.value }),
      parseOptions,
      editorProps: { attributes: () => ({ role: editable() ? 'textbox' : 'presentation', class: classes() }) },
      extensions: extensions(join),
      editable: editable(),
      onCreate: ({ editor: created }) => {
        rendered = true
        settle(created as Editor, caret, focus)
        created.view.hasFocus() ? keys?.typeInto(created.view) : keys?.stop()
      },
      onDestroy: () => keys?.stop(),
      onUpdate: ({ editor: changed }) => {
        if (join || !changed.isEditable || !(rendered || changed.view.hasFocus())) {
          return
        }
        html.value = changed.isEmpty ? null : site.toStoredHtml(changed.getHTML())
      },
    })
    editor.value = made
    editorKey.value++
    previous && nextTick(() => nextTick(() => {
      previous.destroy()
      editor.value === made && settle(made, caret, focus)
    }))
  }

  watch(html, (value) => {
    const current = live()
    current && !builtOn.value && applyRemoteContent(current, value)
  })

  return {
    editor,
    editorKey,
    builtOn,
    aloneExtensions,
    element,
    live,
    build,
    textOf: (doc: Y.Doc) => textOfNode(yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment('default'), textSchema)),
    clearUndo: () => live() && yUndoPluginKey.getState(live()!.state)?.undoManager.clear(),
    setEditable: () => {
      const current = live()
      current && current.isEditable !== editable() && current.setEditable(editable(), false)
    },
    destroy: () => editor.value?.destroy(),
  }
}
