// A field's session on its text: asks the server for an editor ID before each join, read-only if it is refused one until a join is let in, which clears the refusal from its saver, and asking again more slowly while it can't be had, each slower wait up to half as long again by its own draw, and saying the server can't be reached after 20 s of that, cleared from its saver once it is reached, and joins its room under that ID naming the grants of the newest IDs its unsaved words were typed under and, while there is room, of the one its editor still types under, and then of those every own update its messages show, run or hold was typed under, follows its name and whether it is edited alone, rejoins after any end through the fence, holds typing from each build until the owner's hello for that join, asked naming the ops it last saw, ending a join that goes 20 s without it and joining again, locks and unlocks with each op, puts a Keep mine's words back as the window's own typing under the IDs its join names, at once or, while locked or waiting for a hello, at the unlock, each chosen meanwhile in turn, before the keys held through it go in, showing its message again with Copy and Use theirs only when they can't go in there or the text's history was rebuilt, and in place of the window's own message, with Copy only, when the window is refused first, takes no notice or Delete from an op its tab started, checks its words at an unlock whose lock never came without unlocking anything, taking a Delete's heard while a rejoin waits as a Delete, and shows the conflict message when a change lost a window's own words or the room would not take them, or, in place of putting them in, when keys held through a Delete type something, and, after a Delete, at its unlock or one learned of only at a rejoin, only its own changes go in by Keep mine, so a deleted draft never comes back, and leaves the field saying it was refused or can't reach the server when a message closes, the latter until it is reached again.
import { ref, shallowRef, watch } from 'vue'
import { WebSocketStatus } from '@hocuspocus/provider'
import * as Y from 'yjs'
import type { Conflict, LockPorts, TextSession, TextSessionDeps } from './contracts'
import { afterOp, afterUnheld } from './after-op'
import { useConflict } from './conflict'
import type { Offer } from './conflict'
import { copyAt, copyOf } from './copy'
import { opChangeOf } from './delete-sets'
import type { OpChange } from './delete-sets'
import { EMPTY, HELLO_MS, useFence } from './fence'
import { awaitHello } from './greeting'
import { heldOpen } from './held-open'
import { openJoin } from './join'
import type { JoinHandlers, OpenJoin } from './join'
import { keepInto, keysErasing, shownLost } from './keep-onto'
import type { Fits, Keeping } from './keep-onto'
import { requestLadder } from './ladder'
import { writtenUnder } from './own-changes'
import { windowLock } from './lock'
import { encodeMessage } from './protocol'
import type { Messages } from './protocol'
import { serverSaves } from './saves'
import { MAX_EDITOR_IDS, pairOf } from './shared-text'
import { askEditorId, connected, genOf, grantOf, JOIN_MS, keepGrant, noteGen, onSocket, startedHere } from './socket'
import type { IdAnswer } from './socket'

export { HELLO_MS } from './fence'
export { JOIN_MS }
export { COVER_MS, LOCK_EXPIRES_MS } from './lock'
export const REFUSED_MESSAGE = 'You can no longer edit this text. Sign in again to go on.'
export const UNREACHABLE_MESSAGE = 'The server for this text can\'t be reached.'
const CLOSES_FORGOTTEN_MS = 90_000

type ToWindow = Messages['toWindow']
type Unlock = Extract<ToWindow, { type: 'unlock' }>

function fromOthers(message: ToWindow): ToWindow {
  switch (message.type) {
    case 'unlock':
      return startedHere(message.opId) ? { ...message, notice: undefined, deleted: undefined } : message
    case 'hello':
      return { ...message, ...(startedHere(message.noticeOp) && { notice: undefined }), deletes: message.deletes?.filter(one => !startedHere(one.opId)) }
    default:
      return message
  }
}

export function useTextSession(deps: TextSessionDeps): TextSession {
  const random = deps.random ?? Math.random
  let deletedBy: { notice?: string } | undefined
  const due: Offer[] = []
  const unlocking: LockPorts = {
    lockInput: () => deps.ports.lockInput(),
    held: keysErasing(copy => deps.ports.held(copy)),
    keep: put => deps.ports.keep(put),
    unlockInput(replay) {
      keepDue()
      deps.ports.unlockInput(replay)
    },
    clearUndo: () => deps.ports.clearUndo(),
    focused: () => deps.ports.focused(),
  }
  const greeting = awaitHello({ ports: unlocking, ms: 2 * JOIN_MS, shownAfter: HELLO_MS, unreachable: on => handlers.unreachable(on), expired: join => (join as OpenJoin).end('expired'), takes: askedHeld })
  const ports = greeting.ports
  const joined = shallowRef<OpenJoin>()
  const locked = ref(false)
  const notice = ref<string>()
  const refused = ref(false)
  const gone = ref(false)
  const unreachable = ref(false)
  const ladder = requestLadder()
  const locks = new WeakMap<OpenJoin, ReturnType<typeof windowLock>>()
  const send = (join: OpenJoin, message: Messages['fromWindow']) => join.provider.sendStateless(encodeMessage('fromWindow', message))
  const held = heldOpen({ saves: () => saves, open: on => openJoin(deps.name(), genOf(deps.name()), deps.baseURL, on), joining: () => !!joined.value || !!rejoining })
  const saves = serverSaves({ saver: deps.saver, provider: () => (joined.value?.synced ? joined.value.provider : undefined) ?? held.provider(), reach: held.ask })
  const conflicts = useConflict({ saver: deps.saver, copy: deps.copy ?? (text => navigator.clipboard?.writeText(text)), tookTheirs, keep })
  const show = (shown: Conflict, words: Y.Doc, { lost, own, erased }: Pick<Offer, 'lost' | 'own' | 'erased'> = {}) => conflicts.show(shown, words, { ...(lost && { lost }), ...(own && { own }), ...(erased && { erased }), gen: genOf(deps.name()) })
  const fence = useFence({ deps: { textOf: deps.textOf, ports, build: (join, focus) => {
    deps.build(join, focus)
    greeting.built(join)
  } }, show, notice: text => notice.value = text, release, lockedOn: join => !!locks.get(join)?.current.value, deleted: deletedWith, deletion: { by: () => deletedBy, taken: () => deletedBy = undefined } })
  const named = new WeakMap<OpenJoin, () => number[]>()
  let wanted = false
  let refusalShown = false
  let unreachableShown = false
  let closes = 0
  let lastClose = 0
  let rejoining: (() => void) | undefined
  let unissued: ReturnType<typeof setTimeout> | undefined

  function askedHeld(replay: boolean) {
    const asking = deletedBy
    const built = fence.built()
    deletedBy = undefined
    if (!replay || !asking || !built || conflicts.conflict.value) {
      return false
    }
    const copy = copyOf(built.doc)
    const { lost } = shownLost(copy, Y.createDeleteSet())
    const { text, words, typed, erased } = unlocking.held(copy)
    typed && show({ text, ...(asking.notice && { notice: asking.notice }) }, words, { lost, ...(erased && { erased }) })
    return typed
  }

  function deletedWith(by: string | undefined) {
    deletedBy = { notice: by }
  }

  function keep(offer: Offer) {
    due.push(offer)
    keepDue()
  }

  function keepDue() {
    const join = joined.value
    if (!due.length || !join?.synced || join !== fence.built() || locked.value || greeting.waiting()) {
      return
    }
    const failed = due.splice(0).filter(offer => !keepOne(join, offer))
    failed.length && conflicts.unplaced(failed)
  }

  function keepOne(join: OpenJoin, offer: Offer) {
    const keeping: Keeping | undefined = offer.lost && offer.gen === join.gen ? { words: offer.words, lost: offer.lost, ...(offer.own && { own: offer.own }), ...(offer.erased && { erased: offer.erased }) } : undefined
    const typed = (fits: Fits) => !!keeping && keepInto(join.doc, keeping, { fits, named: new Set(named.get(join)?.() ?? []) })
    return ports.keep(typed)
  }

  function deleting(unlock: Unlock) {
    unlock.deleted && deletedWith(unlock.notice)
  }

  function release(replay: boolean) {
    if (locked.value) {
      locked.value = false
      ladder.end('locked')
      ports.unlockInput(replay)
      return
    }
    greeting.settle(replay)
  }

  const handlers: JoinHandlers = {
    synced(join) {
      if (join === joined.value) {
        refusalShown && letBackIn()
        saves.joined()
        const after = fence.seenOps()
        send(join, { type: 'hello', ...(after !== undefined && { after }) })
        fence.synced(join)
      }
    },
    message(join, heard) {
      if (join !== joined.value) {
        return
      }
      const message = fromOthers(heard)
      switch (message.type) {
        case 'lock':
          notice.value = undefined
          locked.value = true
          ladder.begin('locked')
          return locks.get(join)!.heard(message.opId)
        case 'unlock':
          return locks.get(join)!.unlock(message)
        case 'hello':
          fence.heard(message, join)
          return greeting.hello(join)
        case 'saved':
          return fence.saved(message.base)
        case 'lineage':
          noteGen(join.text, message.gen)
          return join.end('lineage')
      }
    },
    payload: (join, payload) => join === joined.value ? saves.heard(payload) : held.heard(join, payload),
    updated(join, fromRoom) {
      fromRoom ? join.synced && join === fence.built() && !locked.value && saves.typedElsewhere() : saves.typed()
    },
    ended(join, reason, isGone) {
      greeting.ended(join)
      fence.ended(join, locks.get(join)?.unfinished(), locks.get(join)?.missed())
      locks.get(join)?.end()
      if (join !== joined.value) {
        return
      }
      joined.value = undefined
      const built = fence.built()
      if (reason === 'refused') {
        return refuse()
      }
      if (reason === 'unapplied') {
        built?.own.pastBase(fence.base() ?? EMPTY) && show({ text: deps.textOf(built.doc) }, built.doc, shownLost(built.doc, Y.createDeleteSet()))
        fence.carry()
        return rejoinAfter(true, locked.value)
      }
      if (isGone || reason === 'alone' || reason === 'unmount') {
        gone.value ||= isGone
        greeting.drop()
        return release(false)
      }
      rejoinAfter(reason === 'closed' || reason === 'cut', locked.value)
    },
    waiting: on => on ? ladder.begin('join') : ladder.end('join'),
    unreachable(on) {
      unreachable.value = on
      if (on) {
        if (!unreachableShown && !conflicts.conflict.value) {
          unreachableShown = true
          deps.saver().failed(UNREACHABLE_MESSAGE)
        }
        return
      }
      unreachableShown && saves.cleared()
      unreachableShown = false
    },
  }

  function statusBack() {
    if (refused.value) {
      return deps.saver().failed(REFUSED_MESSAGE)
    }
    if (unreachable.value) {
      unreachableShown = true
      return deps.saver().failed(UNREACHABLE_MESSAGE)
    }
    saves.cleared()
  }

  function tookTheirs() {
    saves.tookTheirs()
    if (refused.value || unreachable.value) {
      statusBack()
    }
  }

  function refuse() {
    const built = fence.built()
    greeting.drop()
    refused.value = true
    refusalShown = true
    deps.saver().failed(REFUSED_MESSAGE)
    const kept = due.splice(0)
    if (kept.length) {
      kept.forEach(offer => show({ text: offer.shown.text, copyOnly: true }, offer.words))
    }
    else {
      built?.own.pastBase(fence.base() ?? EMPTY) && show({ text: deps.textOf(built.doc), copyOnly: true }, built.doc)
    }
    release(false)
  }

  function letBackIn() {
    refused.value = false
    refusalShown = false
    saves.cleared()
  }

  function rejoinAfter(closed: boolean, wasLocked: boolean) {
    const now = Date.now()
    closes = closed ? (now - lastClose > CLOSES_FORGOTTEN_MS ? 1 : closes + 1) : 0
    lastClose = closed ? now : lastClose
    const go = () => {
      cancelRejoin()
      wanted && !refused.value && !deps.alone() && join(wasLocked)
    }
    if (closed && closes > 1) {
      const timer = setTimeout(go, Math.min(30_000, 1000 * 2 ** (closes - 2)) * (1 + random() / 2))
      rejoining = () => clearTimeout(timer)
    }
    else if (!closed && !connected()) {
      rejoining = onSocket(deps.baseURL, 'status', ({ status }: { status: WebSocketStatus }) => status === WebSocketStatus.Connected && go())
    }
    else {
      go()
    }
  }

  function cancelRejoin() {
    rejoining?.()
    rejoining = undefined
  }

  function join(wasLocked = false) {
    const text = deps.name()
    const gen = genOf(text)
    let cancelled = false
    rejoining = () => {
      cancelled = true
    }
    ladder.begin('issue')
    unissued ??= setTimeout(() => handlers.unreachable(true), 2 * JOIN_MS)
    void askEditorId(text, gen, deps.baseURL).then((issued) => {
      if (cancelled) {
        return
      }
      rejoining = undefined
      issued && issuedNow(issued === 'refused')
      issued === 'refused' ? refuse() : issued ? joinAs(text, gen, issued, wasLocked) : rejoinAfter(true, wasLocked)
    })
  }

  function issuedNow(refusing = false) {
    ladder.end('issue')
    clearTimeout(unissued)
    unissued = undefined
    unreachableShown &&= !refusing
    unreachable.value && !greeting.late() && handlers.unreachable(false)
  }

  function joinAs(text: string, gen: number, issued: IdAnswer, wasLocked: boolean) {
    keepGrant(issued.user, issued.clientId, pairOf(issued))
    fence.meet(text, issued.user)
    let names: number[] | undefined
    const naming = () => names ??= [issued.clientId, ...namedIds().filter(id => grantOf(issued.user, id))]
    const next = openJoin(text, gen, deps.baseURL, handlers, issued, () => naming().flatMap(id => grantOf(issued.user, id) ?? []))
    named.set(next, naming)
    locks.set(next, windowLock({
      doc: next.doc,
      ports,
      send: message => send(next, message),
      expired: () => next.end('expired'),
      uncovered(unlock) {
        deleting(unlock)
        fence.saw(unlock)
        next.end('expired')
      },
      unlocked: (unlock, copy, also) => afterUnlock(next, unlock, copy, also),
      unheld: (unlock, copy) => checkUnheld(next, unlock, copy),
    }))
    joined.value = next
    fence.expect(next, wasLocked)
  }

  function namedIds() {
    const built = fence.built()
    const written = built ? writtenUnder(built.own, built.doc, fence.base()) : []
    const kept = conflicts.ownIds(due).filter(id => !written.includes(id))
    return [...written, ...kept].slice(0, MAX_EDITOR_IDS - 1)
  }

  function roomAt(doc: Y.Doc, unlock: Unlock) {
    return copyAt(copyOf(doc), Y.createSnapshot(Y.decodeUpdate(unlock.edit).ds, Y.decodeStateVector(unlock.sv)))
  }

  function afterUnlock(join: OpenJoin, unlock: Unlock, copy: Y.Doc, also: readonly OpChange[]) {
    deleting(unlock)
    fence.saw(unlock)
    if (fence.unlocked(join, unlock, also)) {
      return
    }
    fence.saved(unlock.base)
    locked.value = false
    ladder.end('locked')
    let offer: Offer | undefined
    const ownOnly = () => {
      offer = fence.offer({ last: copy, fresh: roomAt(join.doc, unlock), own: join.own, ops: [...also, opChangeOf(unlock)], held: true, notice: unlock.notice })
      return offer && { conflict: offer.shown, words: offer.words }
    }
    const shown = afterOp({ copy, own: join.own, changed: unlock.changed, sv: unlock.sv, edit: unlock.edit, base: unlock.base, prior: unlock.prior, takeOut: unlock.takeOut, also, ports, ...(unlock.notice && { notice: unlock.notice }), ...(unlock.deleted && { instead: ownOnly }) })
    fence.checked()
    if (offer) {
      show(offer.shown, offer.words, offer)
    }
    else {
      shown ? show(shown.conflict, shown.words, shown) : notice.value = unlock.notice
    }
  }

  function checkUnheld(join: OpenJoin, unlock: Unlock, copy: Y.Doc) {
    if (fence.unheld(join, unlock, () => deleting(unlock))) {
      return
    }
    const shown = afterUnheld({ copy, own: join.own, changed: unlock.changed, edit: unlock.edit, base: unlock.base, prior: unlock.prior, takeOut: unlock.takeOut, ports, ...(unlock.notice && { notice: unlock.notice }) })
    shown && show(shown.conflict, shown.words, shown)
  }

  function leave(reason: 'alone' | 'unmount') {
    cancelRejoin()
    issuedNow()
    const current = joined.value
    current?.synced && saves.busy() && held.linger(current)
    current?.end(reason)
    greeting.drop()
    fence.forget()
  }

  watch([deps.name, deps.alone], ([, alone]) => {
    if (wanted) {
      leave(alone ? 'alone' : 'unmount')
      alone || join()
    }
  }, { flush: 'sync' })

  return {
    joined,
    locked,
    awaiting: greeting.awaiting,
    conflict: conflicts.conflict,
    notice,
    refused,
    gone,
    unreachable,
    ladder: ladder.stage,
    connect() {
      wanted = true
      if (refused.value) {
        refused.value = false
        due.length = 0
        conflicts.drop()
        fence.carry()
      }
      joined.value || rejoining || deps.alone() || join()
    },
    disconnect() {
      wanted = false
      leave('unmount')
      due.length = 0
      conflicts.drop()
      ladder.clear()
      release(false)
    },
    flush() {
      const key = `flush:${Date.now()}:${Math.random()}`
      ladder.begin(key)
      return saves.flush().finally(() => ladder.end(key))
    },
    keepMine: conflicts.keepMine,
    useTheirs: conflicts.useTheirs,
    copy: conflicts.copy,
  }
}
