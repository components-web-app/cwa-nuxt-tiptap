// Holds a field's room open while it is co-edited: opens each room with a new document, locks while an operation runs, follows the unlock, `moved` or the page to the next room, shows the conflict message the base rule raises, and keeps a save still in flight until it is answered.
import { computed, ref, shallowRef } from 'vue'
import { WebSocketStatus } from '@hocuspocus/provider'
import type { HocuspocusProvider } from '@hocuspocus/provider'
import * as Y from 'yjs'
import type { CwaFieldSaver } from '#cwa/composables/cwa-field-saver'
import { requestLadder } from './ladder'
import { windowLock } from './lock'
import { ownChanges } from './own-changes'
import { decodeMessage, encodeMessage } from './protocol'
import type { Messages } from './protocol'
import { FLUSH_MS } from './server-saves'
import { FORBIDDEN, sharedTextName } from './shared-text'
import { epochOf, holdSharedText, noteEpoch } from './socket'

export type Shared = { doc: Y.Doc, provider: HocuspocusProvider }
export const ENDED_MESSAGE = 'This version was published or deleted elsewhere.'
export const REFUSED_MESSAGE = 'You can no longer edit this text. Sign in again to go on.'
export const RELOAD_AFTER_MS = 10_000
export const JOIN_MS = 10_000
export const UNREACHABLE_MESSAGE = 'The server for this text can\'t be reached.'

export interface Conflict { doc: Y.Doc, text: string, notice?: string, copyOnly: boolean }

export function conflictMessage(notice?: string) {
  return notice ? `This text was changed (${notice}) before your last edits were saved.` : 'This text was changed before your last edits were saved.'
}

export const roomOf = (text: string, epoch: number) => `${text}@${epoch}`

const fieldOf = (text: string) => text.slice(text.lastIndexOf('#') + 1)
const iriOf = (text: string) => text.slice(0, text.lastIndexOf('#'))

export interface ConnectionSaves {
  heard: (payload: string) => boolean
  typed: () => void
  tookTheirs: () => void
  typedElsewhere: () => void
  flush: (on: { sendStateless: (payload: string) => void }) => Promise<unknown>
  busy: () => boolean
  waiting: () => boolean
  stopWaiting: () => void
  unanswered: () => void
}

export interface ConnectionDeps<Keys extends { stop: () => void }> {
  name: () => string
  baseURL: string
  saver: () => Pick<CwaFieldSaver, 'failed' | 'conflict' | 'resolved'>
  saves: ConnectionSaves
  holdKeys: () => Keys
  focused: () => boolean
  build: (shared: Shared, focus: boolean, keys: Keys | undefined) => void
  textOf: (doc: Y.Doc) => string
  handoff: (iri: string) => boolean
  copy?: (text: string) => Promise<void> | void
}

let opCount = 0
const newOpId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${++opCount}`

export function useConnection<Keys extends { stop: () => void }>({ name, baseURL, saver, saves, holdKeys, focused, build, textOf, handoff, copy = text => navigator.clipboard?.writeText(text) }: ConnectionDeps<Keys>) {
  type Lock = ReturnType<typeof windowLock>
  type Held = Shared & { text: string, epoch: number, room: string, lock: Lock, own: ReturnType<typeof ownChanges>, quiet: () => void, release: (options?: { keepDocument?: boolean }) => void }
  const shared = shallowRef<Held>()
  const answering = shallowRef<Held>()
  const refused = ref(false)
  const conflict = shallowRef<Conflict>()
  const keeping = shallowRef<{ opId: string, conflict: Conflict }>()
  const notice = ref<string>()
  const ended = ref<string>()
  const reload = ref(false)
  const unreachable = ref(false)
  const ladder = requestLadder()
  const lock = computed(() => shared.value?.lock.current.value)
  let keys: Keys | undefined
  let answered = () => {}
  let reloadTimer: ReturnType<typeof setTimeout> | undefined
  let handoffOp: string | undefined

  function letGo() {
    answered()
    answered = () => {}
  }

  function send(on: Held, message: Messages['fromWindow']) {
    on.provider.sendStateless(encodeMessage('fromWindow', message))
  }

  function dropConflict(copyOnlyToo = true) {
    const open = conflict.value
    if (open?.copyOnly && !copyOnlyToo) {
      return
    }
    conflict.value = undefined
    open && open.doc !== shared.value?.doc && open.doc.destroy()
    open && saver().resolved()
  }

  function showConflict(shown: Conflict) {
    conflict.value = shown
    shown.copyOnly || saver().conflict({ value: shown.text, keepMine, loadNew: useTheirs })
  }

  function keepMine() {
    const open = conflict.value
    const on = shared.value
    if (!open || open.copyOnly || !on) {
      return
    }
    const opId = newOpId()
    conflict.value = undefined
    keeping.value = { opId, conflict: open }
    saver().resolved()
    ladder.begin(`start:${opId}`)
    send(on, { type: 'start', opId, op: { kind: 'keep', room: on.room, update: Y.encodeStateAsUpdate(open.doc) } })
  }

  function useTheirs() {
    if (!conflict.value) {
      return
    }
    dropConflict()
    saves.tookTheirs()
  }

  function copyConflict() {
    const open = conflict.value
    return open ? Promise.resolve(copy(open.text)) : Promise.resolve()
  }

  function endKeeping(opId: string, failed: boolean) {
    const kept = keeping.value
    if (kept?.opId !== opId) {
      return
    }
    keeping.value = undefined
    failed ? showConflict(kept.conflict) : kept.conflict.doc.destroy()
  }

  function stopReload() {
    clearTimeout(reloadTimer)
    reload.value = false
    ended.value = undefined
  }

  function disconnect({ leaving = false } = {}) {
    keys?.stop()
    keys = undefined
    ladder.clear()
    dropConflict(leaving)
    keeping.value?.conflict.doc.destroy()
    keeping.value = undefined
    const current = shared.value
    shared.value = undefined
    if (!current || refused.value || !saves.busy()) {
      saves.stopWaiting()
      current?.release()
      return
    }
    current.quiet()
    waitOn(current)
  }

  function waitOn(current: Held) {
    letGo()
    answering.value = current
    const timer = setTimeout(() => {
      saves.unanswered()
      saves.stopWaiting()
      letGo()
    }, FLUSH_MS)
    answered = () => {
      clearTimeout(timer)
      answering.value === current && (answering.value = undefined)
      current.release()
    }
  }

  function retry<T>() {
    return new Promise<T | false>((resolve) => {
      const text = name()
      const { provider, release } = holdSharedText(roomOf(text, epochOf(text)), baseURL)
      let asked = false
      const flush = () => {
        provider.off('synced', flush)
        asked = true
        saves.flush(provider).then(answer => resolve(answer as T | false))
      }
      const onStateless = ({ payload }: { payload: string }) => heardSave(payload) && answering.value === current && !saves.waiting() && letGo()
      const current = {
        doc: provider.document,
        provider,
        release() {
          provider.off('synced', flush)
          provider.off('stateless', onStateless)
          release()
          asked || resolve(false)
        },
      } as Held
      provider.on('stateless', onStateless)
      waitOn(current)
      provider.synced ? flush() : provider.on('synced', flush)
    })
  }

  function heardSave(payload: string) {
    try {
      return saves.heard(payload)
    }
    catch {
      return false
    }
  }

  function connect(focus: boolean, again = false) {
    disconnect({ leaving: true })
    stopReload()
    const text = name()
    open(text, epochOf(text), focus, focus && !again ? holdKeys() : undefined)
  }

  function switchTo(text: string, epoch: number, carried?: Conflict) {
    const current = shared.value!
    carried && showConflict(carried)
    open(text, epoch, focused(), undefined)
    current.release({ keepDocument: !!carried })
  }

  function follow() {
    const current = shared.value
    const text = name()
    if (!current || ended.value) {
      return connect(focused())
    }
    if (current.text === text || keeping.value || saves.busy()) {
      return
    }
    ladder.end('locked')
    switchTo(text, epochOf(text))
  }

  function open(text: string, epoch: number, focus: boolean, pressed: Keys | undefined) {
    keys = pressed ?? keys
    noteEpoch(text, epoch)
    const room = roomOf(text, epoch)
    const { provider, name: siteRoom, release } = holdSharedText(room, baseURL)
    letGo()
    const doc = provider.document
    const own = ownChanges(doc, origin => origin === provider)
    let built = false
    let handedOff = false
    const joinKey = `join:${siteRoom}`
    let joinTimers: ReturnType<typeof setTimeout>[] = []
    let saidUnreachable = false
    const disarmJoin = () => {
      joinTimers.forEach(clearTimeout)
      joinTimers = []
      ladder.end(joinKey)
      if (saidUnreachable) {
        saidUnreachable = false
        unreachable.value = false
        saver().resolved()
      }
    }
    const waitingToJoin = () => shared.value === current && !built && !provider.synced
    const armJoin = () => {
      if (!waitingToJoin() || joinTimers.length || provider.configuration.websocketProvider.status !== WebSocketStatus.Connected) {
        return
      }
      ladder.begin(joinKey)
      joinTimers = [
        setTimeout(() => waitingToJoin() && (provider.isAuthenticated ? provider.forceSync() : provider.authenticate()), JOIN_MS),
        setTimeout(() => {
          if (!waitingToJoin() || conflict.value) {
            return
          }
          saidUnreachable = true
          unreachable.value = true
          saver().failed(UNREACHABLE_MESSAGE)
        }, 2 * JOIN_MS),
      ]
    }
    const onStatus = ({ status }: { status: WebSocketStatus }) => status === WebSocketStatus.Connected ? armJoin() : disarmJoin()
    const lockHere = windowLock({
      provider,
      sendLocked: (opId) => {
        ladder.begin('locked')
        send(current, { type: 'locked', opId })
      },
      answersAtOnce: () => !!conflict.value,
      typist: opId => opId === handoffOp,
      expired: () => {
        ladder.end('locked')
        send(current, { type: 'resync', room: siteRoom })
        provider.forceSync()
      },
    })
    const quietLock = windowLock({
      provider,
      sendLocked: opId => send(current, { type: 'locked', opId }),
      answersAtOnce: () => false,
      typist: () => false,
      expired: () => {},
    })
    const onUnlock = ({ opId, epoch: next, base, prior, name: to, notice: told }: Extract<Messages['toWindow'], { type: 'unlock' }>) => {
      ladder.end('locked')
      ladder.end(`start:${opId}`)
      const target = to ? sharedTextName(to, fieldOf(text)) : text
      const stays = target === text && next <= epoch
      endKeeping(opId, stays && textOf(doc) !== keeping.value?.conflict.text)
      if (stays) {
        lockHere.end()
        provider.hasUnsyncedChanges && provider.forceSync()
        return
      }
      const lost = own.pastBase(base, prior)
      switchTo(target, next, lost ? { doc, text: textOf(doc), notice: told, copyOnly: false } : undefined)
      notice.value = lost ? undefined : told
    }
    const onMoved = ({ epoch: next, name: to }: Extract<Messages['toWindow'], { type: 'moved' }>) => {
      const target = to ? sharedTextName(to, fieldOf(text)) : text
      if (target === text && next <= epoch) {
        return
      }
      const lost = !conflict.value && saves.busy() && own.pastBase(Y.encodeSnapshot(Y.emptySnapshot))
      ladder.end('locked')
      switchTo(target, next, lost ? { doc, text: textOf(doc), copyOnly: false } : undefined)
    }
    const onEnded = () => {
      const typed = !conflict.value && saves.busy() && own.pastBase(Y.encodeSnapshot(Y.emptySnapshot))
      lockHere.end()
      ladder.clear()
      typed && showConflict({ doc, text: textOf(doc), copyOnly: true })
      current.release({ keepDocument: typed })
      shared.value = undefined
      ended.value = text
      saver().failed(ENDED_MESSAGE)
      clearTimeout(reloadTimer)
      reloadTimer = setTimeout(() => reload.value = true, RELOAD_AFTER_MS)
    }
    const onStateless = ({ payload }: { payload: string }) => {
      const message = decodeMessage('toWindow', payload)
      if (!message) {
        heardSave(payload) && answering.value === current && !saves.waiting() && letGo()
        return
      }
      if (shared.value !== current) {
        message.type === 'lock' ? quietLock.heard(message.opId) : message.type === 'unlock' && quietLock.end()
        return
      }
      switch (message.type) {
        case 'lock':
          notice.value = undefined
          lockHere.heard(message.opId)
          ladder.end(`start:${message.opId}`)
          return
        case 'unlock':
          return onUnlock(message)
        case 'moved':
          return onMoved(message)
        case 'ended':
          return onEnded()
        case 'go':
          return ladder.end(`start:${message.opId}`)
        case 'fail':
          ladder.end(`start:${message.opId}`)
          return endKeeping(message.opId, true)
      }
    }
    const onFailed = () => {
      disarmJoin()
      refused.value = true
      saver().failed(REFUSED_MESSAGE)
      const typed = saves.busy() && own.pastBase(Y.encodeSnapshot(Y.emptySnapshot))
      typed && !conflict.value && showConflict({ doc, text: textOf(doc), copyOnly: true })
    }
    const onClose = ({ event }: { event?: { code?: number, reason?: string } }) => {
      if (event?.code === FORBIDDEN || event?.reason === 'Forbidden') {
        onFailed()
      }
    }
    const onUpdate = (_update: Uint8Array, origin: unknown) => {
      if (origin === provider) {
        provider.synced && built && saves.typedElsewhere()
        return
      }
      saves.typed()
      if (!handedOff && handoff(iriOf(text))) {
        handedOff = true
        handoffOp = newOpId()
        send(current, { type: 'start', opId: handoffOp, op: { kind: 'handoff', room: siteRoom } })
      }
    }
    let quiet = false
    const current: Held = {
      doc,
      provider,
      text,
      epoch,
      room: siteRoom,
      lock: lockHere,
      own,
      quiet() {
        if (quiet) {
          return
        }
        quiet = true
        disarmJoin()
        provider.off('status', onStatus)
        lockHere.end()
        own.stop()
        provider.off('authenticationFailed', onFailed)
        provider.off('close', onClose)
        provider.off('synced', onSynced)
        doc.off('update', onUpdate)
      },
      release(options) {
        current.quiet()
        quietLock.end()
        provider.off('stateless', onStateless)
        release(options)
      },
    }
    function onSynced() {
      if (shared.value === current && provider.synced && !built) {
        disarmJoin()
        built = true
        build(current, focus, keys)
        keys = undefined
      }
    }
    shared.value = current
    provider.on('stateless', onStateless)
    provider.on('authenticationFailed', onFailed)
    provider.on('close', onClose)
    provider.on('synced', onSynced)
    provider.on('status', onStatus)
    doc.on('update', onUpdate)
    provider.synced ? onSynced() : armJoin()
  }

  return {
    shared,
    answering,
    refused,
    lock,
    conflict,
    keeping,
    notice,
    ended,
    reload,
    unreachable,
    ladder: ladder.stage,
    holding: computed(() => shared.value?.text),
    savesTo: computed(() => shared.value && iriOf(shared.value.text)),
    connect,
    follow,
    disconnect,
    retry,
    keepMine,
    useTheirs,
    copy: copyConflict,
    flushing: <T>(flush: () => Promise<T>) => {
      const key = `flush:${newOpId()}`
      ladder.begin(key)
      return flush().finally(() => ladder.end(key))
    },
  }
}
