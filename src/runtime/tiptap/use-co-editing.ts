// Joins the field's shared text through co-editing's session, lends it the editor's lock, keeps the field read-only while its conflict message is open or the Keep mine chosen there runs, through a long wait for its hello and before its first join, holding the keys typed into it before that join for it, and on its text through a deselect until they are in, keeping keys held for a hello that comes while its conflict message is open until that message closes, or until the unlock of the Keep mine chosen there, holding the keys typed while that Keep mine runs, through the unlock of any op ahead of it and of its own, so they go in once it settles, with the caret past what it put back there unless the caret moved meanwhile, and dropping them if the field moves to another text first, with no menus until then, carries the keys it holds, its caret and its focus to the next field put on the same text when it is taken off the page, and says, once a change to the page has settled, when the field edits alone, through its model, instead: a field made read-only while an operation holds its text, or while its conflict message is open or the Keep mine chosen there runs, leaves the text only once it is done.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { EditorView } from '@tiptap/pm/view'
import type { LockPorts } from '../co-editing/contracts'
import { encodeMessage } from '../co-editing/protocol'
import { sharedTextName } from '../co-editing/shared-text'
import { closeTabSocket } from '../co-editing/socket'
import { useTextSession } from '../co-editing/text-session'
import { holdCaretPast } from './caret-past'
import type { CaretPast } from './caret-past'
import { caretKept, focusTaken } from './focus-keep'
import { holdKeys, pressAll } from './held-keys'
import type { HeldKeys } from './held-keys'
import { handOver, takeOver } from './held-over'
import { bareWords, caretOf, heldWords } from './held-text'
import type { HeldCaret } from './held-text'
import { showLock } from './input-lock'
import type { useEditorBuild } from './use-editor'
import { useCwa, useCwaEvents, useCwaFieldSaver, useRuntimeConfig } from '#imports'

export interface CoEditingDeps {
  iri: () => string
  field: string
  label: string
  disabled: () => boolean
  readOnly: () => boolean
  editor: ReturnType<typeof useEditorBuild>
}

export function useCoEditing({ iri, field, label, disabled, readOnly, editor }: CoEditingDeps) {
  const $cwa = useCwa()
  const signedOut = ref(false)
  const aloneByDesign = ref(false)
  watch(() => {
    const draft = $cwa.resources.findDraftComponentIri(iri()).value
    const liveBeside = $cwa.admin.resourceStackManager.forcePublishedVersion.value === true && !!draft && draft !== iri()
    return $cwa.resources.isNewResource(iri()) || liveBeside
  }, alone => aloneByDesign.value = alone, { immediate: true })
  const offline = computed(() => disabled() || readOnly() || signedOut.value)
  const holdsText = ref(false)
  const keysToJoin = ref(false)
  const keysHeld = () => keysToJoin.value = true
  const away = computed(() => signedOut.value || (offline.value && !holdsText.value && !keysToJoin.value))
  const published = new Map<string, string>()
  const name = computed(() => {
    const shown = iri()
    const found = $cwa.resources.findPublishedComponentIri(shown).value ?? published.get(shown) ?? shown
    published.set(shown, found)
    return sharedTextName(found, field)
  })
  let inputLocked = false
  let replaying = false
  let lockKeys: HeldKeys | undefined
  let lockCaret: HeldCaret | undefined
  let early: HeldKeys | undefined
  let starting: HeldKeys | undefined
  let startKeys: readonly KeyboardEvent[] = []
  let afterConflict: readonly KeyboardEvent[] = []
  let afterConflictOn: string | undefined
  let startCarried = false
  let carried: ReturnType<typeof takeOver>
  let focusNext = false
  let keepKeys: HeldKeys | undefined
  let keepCaret: CaretPast | undefined
  function carriedCaret() {
    if (!editor.live()?.view.hasFocus()) {
      return carried?.caret ?? (keysToJoin.value ? caretKept(editor.live(), false) : undefined)
    }
    return usable.value || !keysToJoin.value ? undefined : caretKept(editor.live(), true)
  }
  const conflictKeys = () => afterConflictOn === name.value ? afterConflict : []
  const lockedKeys = () => [...conflictKeys(), ...startKeys, ...(lockKeys?.held() ?? [])]

  const ports: LockPorts = {
    lockInput() {
      const current = editor.live()
      const carriedToCreate = !!starting && starting === carried?.keys && !current?.isInitialized
      carriedToCreate || takeStarting()
      if (!inputLocked) {
        inputLocked = true
        lockCaret = current?.isInitialized ? caretOf(current) : undefined
      }
      lockKeys ??= holdKeys(ports.focused, { limitMs: null, throughShortcuts: true, after: takeKeepKeys() })
      current && showLock(current)
    },
    held(copy) {
      const { words, typed } = heldWords(copy, lockCaret ?? caretNow(), lockedKeys(), editor.aloneExtensions)
      afterConflict = []
      startKeys = []
      startCarried = false
      lockKeys?.stop()
      lockKeys = undefined
      return { text: editor.textOf(words), words, typed }
    },
    unlockInput(replay) {
      inputLocked = false
      const keys = [...conflictKeys(), ...ports.focused() || startCarried || keysToJoin.value ? startKeys : [], ...lockKeys?.held() ?? []]
      lockKeys?.stop()
      lockKeys = lockCaret = undefined
      startKeys = []
      startCarried = false
      editor.clearUndo()
      const current = editor.live()
      current && showLock(current)
      afterConflict = replay && session.conflict.value ? keys : []
      afterConflictOn = name.value
      const waits = session.keeping.value && !session.conflict.value
      replay && current && !session.conflict.value && !waits && replayKeys(current.view, keys)
      starting || (keysToJoin.value = false)
      session.keeping.value && holdForKeep(replay && waits ? keys : [])
    },
    bare: words => bareWords(words, editor.aloneExtensions),
    clearUndo: editor.clearUndo,
    focused: editor.focused,
  }

  const saver = useCwaFieldSaver(() => aloneByDesign.value || signedOut.value ? undefined : iri(), field, { flush: () => session.flush(), label })
  const session = useTextSession({
    name: () => name.value,
    alone: () => aloneByDesign.value || away.value,
    baseURL: useRuntimeConfig().app.baseURL,
    saver: () => saver,
    ports,
    build(join, focus) {
      if (editor.builtOn.value === join) {
        return
      }
      const keys = early
      const wanted = focus || (focusNext && carried?.focused() !== false)
      early = undefined
      focusNext = false
      starting = keys
      editor.build(join, wanted, keys && { ...keys, typeInto: view => typeOrHold(keys, view) }, carriedCaret())
    },
    textOf: editor.textOf,
  })

  function replayKeys(view: EditorView, keys: readonly KeyboardEvent[]) {
    replaying = true
    try {
      editor.placeCaret()
      pressAll(view, keys)
    }
    finally {
      replaying = false
    }
  }

  function takeKeepKeys() {
    const keys = keepKeys?.held() ?? []
    keepKeys?.stop()
    keepKeys = undefined
    return keys
  }

  function holdForKeep(after: readonly KeyboardEvent[] = []) {
    if (inputLocked) {
      return
    }
    const keys = [...takeKeepKeys(), ...after]
    keepKeys = holdKeys(ports.focused, { limitMs: null, throughShortcuts: true, after: keys })
  }

  function startKeep() {
    keepCaret = holdCaretPast(editor.live())
    holdForKeep()
  }

  function releaseKeep() {
    const keys = takeKeepKeys()
    const current = editor.live()
    keepCaret?.(current)
    keepCaret = undefined
    if (!keys.length || !current) {
      return
    }
    if (session.conflict.value) {
      afterConflict = [...conflictKeys(), ...keys]
      afterConflictOn = name.value
      return
    }
    replayKeys(current.view, keys)
  }

  function takeStarting() {
    starting?.stop()
    if (starting && starting === carried?.keys) {
      startCarried = true
      carried = undefined
    }
    startKeys = [...startKeys, ...starting?.held() ?? []]
    starting = undefined
  }

  function typeOrHold(keys: HeldKeys, view: EditorView) {
    if (starting !== keys) {
      return
    }
    if (inputLocked) {
      return takeStarting()
    }
    starting = undefined
    carried = undefined
    keys.typeInto(view)
    keysToJoin.value = false
  }

  function caretNow() {
    const current = editor.live()
    return current && caretOf(current)
  }

  const usable = computed(() => !offline.value && !session.refused.value && !session.gone.value && !session.conflict.value)
  const joining = () => usable.value && !aloneByDesign.value && !editor.builtOn.value
  const shownLocked = () => session.locked.value || session.awaiting.value || session.keeping.value || !!session.conflict.value || session.unreachable.value || joining()
  const locked = () => !replaying && (inputLocked || shownLocked())
  const editable = computed(() => usable.value && !(aloneByDesign.value && editor.builtOn.value))

  watch(() => session.locked.value || !!session.conflict.value || session.keeping.value, (held) => {
    holdsText.value = held
  })

  watch(() => session.keeping.value, keeping => keeping ? startKeep() : releaseKeep(), { flush: 'post' })

  watch(() => !session.conflict.value && !session.keeping.value && conflictKeys().length > 0, (closed) => {
    const current = editor.live()
    if (closed && current && !inputLocked) {
      const keys = conflictKeys()
      afterConflict = []
      replayKeys(current.view, keys)
    }
  }, { flush: 'post' })

  watch(() => [away.value, aloneByDesign.value, readOnly()] as const, ([isOff, isAlone], [wasOff, , wasViewing]) => {
    const focus = wasOff && !isOff && !wasViewing
    if (isOff || isAlone) {
      early?.stop()
      early = undefined
      keysToJoin.value = false
      focusNext = false
      editor.build(undefined, focus)
      return
    }
    if (focus) {
      focusNext = true
      early?.stop()
      early = holdKeys(() => !focusTaken(editor.element()))
    }
    editor.setEditable()
  }, { flush: 'sync' })

  watch(() => [editable.value, shownLocked()], () => {
    editor.setEditable()
    const current = editor.live()
    current && showLock(current)
  }, { flush: 'sync' })

  const stored = () => $cwa.resources.getResource(iri()).value?.data?.[field] as string | null | undefined
  watch(() => [iri(), stored()] as const, () => session.joined.value?.provider.sendStateless(encodeMessage('fromWindow', { type: 'refresh' })))

  const events = useCwaEvents()
  events.on('cwa:auth:signed-out', () => {
    signedOut.value = true
    closeTabSocket()
  })
  events.on('cwa:auth:signed-in', () => {
    signedOut.value = false
    session.connect()
  })

  onMounted(() => {
    carried = takeOver(name.value, ports.focused, joining, keysHeld)
    early = carried?.keys
    focusNext = !!carried?.focused()
    keysToJoin.value = !!carried?.keys.held().length
    early ??= joining() ? holdKeys(ports.focused, { throughShortcuts: true, onHeld: keysHeld }) : undefined
  })

  onBeforeUnmount(() => {
    const focused = ports.focused() || !!carried?.focused()
    const keys = [...conflictKeys(), ...startKeys, ...starting?.held() ?? [], ...early?.held() ?? [], ...lockKeys?.held() ?? [], ...takeKeepKeys()]
    lockKeys?.stop()
    early?.stop()
    starting?.stop()
    ;(focused || keys.length) && handOver(name.value, keys, carriedCaret() ?? caretKept(editor.live(), focused), focused)
    session.disconnect()
  })

  return {
    session,
    editable,
    locked,
    shownLocked,
    joining: computed(joining),
    disabled: computed(() => offline.value || session.refused.value),
  }
}
