// The contracts between a field's editor and its text's session: the join it builds on, the lock it obeys, the conflict it shows, and the ports the editor lends so this folder never imports TipTap, one of them putting a Keep mine's words back as the editor's own typing once they fit its schema.
import type { Ref, ShallowRef } from 'vue'
import type * as Y from 'yjs'
import type { Awareness } from 'y-protocols/awareness'
import type { CwaFieldSaver } from '#cwa/composables/cwa-field-saver'
import type { DeleteSet } from './delete-sets'
import type { Fits } from './keep-onto'
import type { DeletedAt, OpRan } from './protocol'

export type CwaResource = NonNullable<Parameters<CwaFieldSaver['saved']>[0]>

export interface Seen {
  gen: number
  ops: number
}

export interface Hello extends Seen {
  base: Uint8Array
  notice?: string
  deletes?: DeletedAt[]
  ran?: OpRan[]
}

export type JoinEnd = 'drop' | 'closed' | 'cut' | 'expired' | 'lineage' | 'alone' | 'unmount' | 'refused' | 'unapplied'

export interface Join {
  name: string
  sessionId: string
  doc: Y.Doc
  provider: {
    sendStateless: (payload: string) => void
    awareness: Awareness | null
    on: (event: 'message', listener: () => void) => unknown
    off: (event: 'message', listener: () => void) => unknown
  }
  ended: boolean
  end: (reason: JoinEnd) => void
}

export type Rejoined
  = | { kind: 'build' }
    | { kind: 'merge', update: Uint8Array }
    | { kind: 'conflict', text: string, notice?: string }

export interface Conflict {
  text: string
  notice?: string
  copyOnly?: boolean
  keepless?: boolean
}

export interface LockPorts {
  lockInput: () => void
  held: (copy: Y.Doc) => { text: string, words: Y.Doc, typed: boolean, erased?: DeleteSet }
  keep: (put: (fits: Fits) => boolean) => boolean
  unlockInput: (replay: boolean) => void
  clearUndo: () => void
  focused: () => boolean
}

export interface TextSessionDeps {
  name: () => string
  alone: () => boolean
  baseURL: string
  saver: () => CwaFieldSaver
  ports: LockPorts
  build: (join: Join, focus: boolean) => void
  textOf: (doc: Y.Doc) => string
  copy?: (text: string) => Promise<void> | void
  random?: () => number
}

export interface TextSession {
  joined: ShallowRef<Join | undefined>
  locked: Ref<boolean>
  awaiting: Ref<boolean>
  conflict: ShallowRef<Conflict | undefined>
  notice: Ref<string | undefined>
  refused: Ref<boolean>
  gone: Ref<boolean>
  unreachable: Ref<boolean>
  ladder: Ref<'loading' | 'waiting' | undefined>
  connect: () => void
  disconnect: () => void
  flush: () => Promise<CwaResource | false>
  keepMine: () => Promise<void>
  useTheirs: () => void
  copy: () => Promise<void>
}
