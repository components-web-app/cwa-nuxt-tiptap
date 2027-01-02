// The conflict message a session shows through the field saver, one at a time, the rest waiting in order: Keep mine closes the open one and hands it to the session to put its words back as the window's own typing, those whose words can't go back in showing again at once, in the order they came, with Copy and Use theirs only, Use theirs drops it, and Copy copies it; and the editor IDs every own update a message holds was typed under, the open one's first.
import { shallowRef } from 'vue'
import * as Y from 'yjs'
import type { CwaFieldSaver } from '#cwa/composables/cwa-field-saver'
import type { Conflict } from './contracts'
import type { DeleteSet } from './delete-sets'

export const KEEPLESS_MESSAGE = 'Some of your words can\'t go back in where you typed them. Copy them before you continue.'

export interface Offer { shown: Conflict, words: Y.Doc, lost?: DeleteSet, own?: Uint8Array, erased?: DeleteSet, gen?: number }

export interface ConflictDeps {
  saver: () => Pick<CwaFieldSaver, 'conflict' | 'resolved'>
  copy: (text: string) => Promise<void> | void
  tookTheirs: () => void
  keep: (offer: Offer) => void
}

const clientsOf = (own: Uint8Array) => Y.decodeUpdate(own).structs.map(struct => struct.id.client)

const keepable = ({ shown }: Offer) => !shown.copyOnly && !shown.keepless

export function useConflict({ saver, copy, tookTheirs, keep }: ConflictDeps) {
  const conflict = shallowRef<Conflict>()
  let open: Offer | undefined
  const waiting: Offer[] = []

  function show(offer: Offer) {
    conflict.value = offer.shown
    open = offer
    keepable(offer) && saver().conflict({ value: offer.shown.text, keepMine, loadNew: useTheirs })
  }

  function close() {
    const shown = conflict.value
    conflict.value = undefined
    open = undefined
    shown && saver().resolved()
  }

  function next() {
    const offer = conflict.value ? undefined : waiting.shift()
    offer && show(offer)
  }

  async function keepMine() {
    const offer = open
    if (offer && keepable(offer)) {
      close()
      keep(offer)
      next()
    }
  }

  function useTheirs() {
    if (conflict.value) {
      close()
      tookTheirs()
      next()
    }
  }

  return {
    conflict,
    show(shown: Conflict, words: Y.Doc, kept: Pick<Offer, 'lost' | 'own' | 'erased' | 'gen'> = {}) {
      const offer = { shown: kept.lost || shown.copyOnly ? shown : { ...shown, keepless: true }, words, ...kept }
      conflict.value ? waiting.push(offer) : show(offer)
    },
    unplaced(offers: readonly Offer[]) {
      const again = offers.map(offer => ({ ...offer, shown: { ...offer.shown, keepless: true } }))
      const first = conflict.value ? undefined : again.shift()
      waiting.unshift(...again)
      first && show(first)
    },
    drop() {
      waiting.length = 0
      close()
    },
    keepMine,
    useTheirs,
    copy: () => Promise.resolve(conflict.value && copy(conflict.value.text)),
    ownIds: (also: readonly Offer[] = []) => [...new Set([open, ...waiting, ...also].flatMap(offer => offer?.own ? clientsOf(offer.own) : []))],
  }
}
