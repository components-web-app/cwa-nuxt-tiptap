// Builds the field's TipTap editor, on a join's copy of the text or alone on the field's model, keeping the focus, and the caret after the same characters, put there once, when it is built again, and at once when asked before it is ready, or at the caret carried from an editor taken off the page, where the keys held for that one go in even without the focus and the focus it was handed goes back even from where the page moved it, so keys typed or replayed before it is ready stay where they went, counting the field focused while a build that takes the focus is not ready yet and the focus has not gone elsewhere, and reading the browser's caret before each message from the room.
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
import { besideClicked, caretKept, caretOn, focusTaken } from './focus-keep'
import type { Caret } from './focus-keep'
import type { HeldKeys } from './held-keys'
import { textOfNode } from './held-text'
import { applyRemoteContent } from './remote-content'
import { readCaretBeforeMessages } from './unread-caret'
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
  let placeNow = () => {}
  let taking = () => false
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
    const at = made.isDestroyed ? undefined : caretOn(made, caret)
    at && made.commands.setTextSelection({ from: Math.min(at.from, size), to: Math.min(at.to, size) })
  }

  function settle(made: Editor, caret: Caret, focus: boolean, takesBack: boolean) {
    if (made.isDestroyed) {
      return false
    }
    place(made, caret)
    if (focus && !takesBack && focusTaken(made.view.dom)) {
      return false
    }
    focus && made.view.focus()
    return !focus || made.view.hasFocus()
  }

  function build(join?: Join, wantsFocus = false, keys?: HeldKeys, carried?: Caret) {
    const previous = live()
    const focus = carried ? wantsFocus : (wantsFocus || !!previous?.view.hasFocus()) && !focusTaken(element()) && !besideClicked(element())
    let caret = carried ?? caretKept(previous, focus)
    let rendered = !join
    let settled = false
    let unreadCaret: (() => void) | undefined
    const settleOnce = (on: Editor) => settled ||= settle(on, caret, focus, !!carried)
    builtOn.value = join
    const made = new Editor({
      ...(join ? {} : { content: html.value }),
      parseOptions,
      editorProps: { attributes: () => ({ role: editable() || shownLocked() ? 'textbox' : 'presentation', class: classes() }) },
      extensions: extensions(join),
      editable: editable(),
      onCreate: ({ editor: created }) => {
        rendered = true
        unreadCaret = join && readCaretBeforeMessages(join.provider, created as Editor)
        settleOnce(created as Editor)
        created.view.hasFocus() || carried ? keys?.typeInto(created.view) : keys?.stop()
      },
      onDestroy: () => {
        keys?.stop()
        unreadCaret?.()
      },
      onUpdate: ({ editor: changed }) => {
        if (join || !changed.isEditable || !(rendered || changed.view.hasFocus())) {
          return
        }
        html.value = changed.isEmpty ? null : site.toStoredHtml(changed.getHTML())
      },
    })
    editor.value = made
    editorKey.value++
    taking = () => focus && !made.isInitialized && [made, previous].some(on => !!on && !on.isDestroyed && !focusTaken(on.view.dom))
    placeNow = () => {
      if (!made.isInitialized) {
        place(made, caret)
        caret = undefined
      }
    }
    previous && nextTick(() => nextTick(() => {
      previous.destroy()
      editor.value === made && settleOnce(made)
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
    placeCaret: () => placeNow(),
    focused: () => !!live()?.view.hasFocus() || taking(),
    textOf: (doc: Y.Doc) => textOfNode(yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment('default'), textSchema)),
    clearUndo: () => live() && yUndoPluginKey.getState(live()!.state)?.undoManager.clear(),
    setEditable: () => {
      const current = live()
      current && current.isEditable !== editable() && current.setEditable(editable(), false)
    },
    destroy: () => editor.value?.destroy(),
  }
}
