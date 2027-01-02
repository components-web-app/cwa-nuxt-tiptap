// Runs Publish, Delete, Restore, Keep mine and changes from outside as one process: lock, save, do the work, unlock with a notice.
import type { Document } from '@hocuspocus/server'
import { LOCK_MS, ROOM_MAP } from '../../co-editing/protocol'
import type { LockReason, Notice, RoomState } from '../../co-editing/protocol'
import type { Person } from '../access/access'
import type { HtmlDocument } from '../html/html-document'
import type { Room, Rooms, Stored } from '../rooms/rooms'
import type { Saver } from '../saving/saver'

export const OP_ORIGIN = { source: 'cwa-op' }

type Action = 'publish' | 'delete' | 'restore'

export class Operations {
  private readonly running = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(private readonly rooms: Rooms, private readonly saver: Saver, private readonly html: HtmlDocument) {}

  async begin(person: Person, iri: string, action: Action) {
    await Promise.all(this.rooms.open(person.host, iri).map(async (room) => {
      this.lock(room.document, action)
      this.running.set(room.document.name, setTimeout(() => this.finish(room, person, { reason: action }), LOCK_MS))
      await this.saver.save(room.document)
    }))
  }

  async end(person: Person, iri: string, action: Action) {
    await Promise.all(this.rooms.open(person.host, iri).map(room => this.finish(room, person, { reason: action, user: { id: person.user, name: person.name } })))
  }

  async keep(person: Person, room: Room, html: string) {
    this.lock(room.document, 'keep')
    await this.saver.save(room.document)
    this.html.replace(room.document, html, OP_ORIGIN)
    await this.saver.save(room.document, person)
    this.unlock(room.document, { reason: 'keep', user: { id: person.user, name: person.name } })
  }

  async outside(document: Document, stored: Stored) {
    this.lock(document, 'outside')
    this.rooms.moved(document.name, stored.target)
    this.html.replace(document, stored.html, OP_ORIGIN)
    this.unlock(document, { reason: 'outside' })
  }

  private async finish(room: Room, person: Person, notice: Notice) {
    clearTimeout(this.running.get(room.document.name))
    this.running.delete(room.document.name)
    const stored = await this.rooms.read(room.text, person)
    if (!stored) {
      this.set(room.document, { gone: true, lock: undefined, notice: { ...notice, at: Date.now() } })
      return
    }
    this.rooms.moved(room.document.name, stored.target)
    this.html.replace(room.document, stored.html, OP_ORIGIN)
    this.unlock(room.document, notice)
  }

  private lock(document: Document, reason: LockReason) {
    this.set(document, { lock: { reason, until: Date.now() + LOCK_MS } })
  }

  private unlock(document: Document, notice: Notice) {
    this.set(document, { lock: undefined, notice: { ...notice, at: Date.now() } })
  }

  private set(document: Document, state: Partial<RoomState>) {
    const map = document.getMap(ROOM_MAP)
    document.transact(() => Object.entries(state).forEach(([key, value]) => value === undefined ? map.delete(key) : map.set(key, value)), OP_ORIGIN)
  }
}
