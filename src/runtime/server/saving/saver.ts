// Saves a text to the API with the cookie of someone connected here who changed it since the last save.
import * as Y from 'yjs'
import type { Document, Extension, onChangePayload, onDisconnectPayload, onStoreDocumentPayload } from '@hocuspocus/server'
import { encodeMessage } from '../../co-editing/protocol'
import type { Api } from '../api/api'
import type { Access, Context, Person } from '../access/access'
import { personOf } from '../access/access'
import type { HtmlDocument } from '../html/html-document'
import type { Rooms, Stored } from '../rooms/rooms'

const RETRY_MS = 5_000
const FAILED = 'This text could not be saved. It is tried again shortly.'
const ok = (status: number) => status >= 200 && status < 300

export class Saver implements Extension {
  extensionName = 'cwa-saver'
  private readonly changed = new Map<string, Map<string, Person>>()
  private readonly saving = new Map<string, Promise<unknown>>()

  constructor(private readonly api: Api, private readonly html: HtmlDocument, private readonly rooms: Rooms, private readonly access: Access, private readonly outside: (document: Document, stored: Stored) => Promise<void>) {}

  async onChange({ documentName, transactionOrigin }: onChangePayload<Context>) {
    const person = personOf(transactionOrigin)
    person && this.people(documentName).set(person.user, person)
  }

  async onStoreDocument({ document }: onStoreDocumentPayload<Context>) {
    await this.save(document)
  }

  async onDisconnect({ document, context }: onDisconnectPayload<Context>) {
    const people = document && this.people(document.name)
    if (people?.get(context.person?.user) === context.person) {
      await this.save(document!, context.person)
      people.get(context.person.user) === context.person && people.delete(context.person.user)
    }
  }

  async afterUnloadDocument({ documentName }: { documentName: string }) {
    this.changed.delete(documentName)
  }

  async save(document: Document, by?: Person): Promise<unknown> {
    const running = this.saving.get(document.name)
    if (running) {
      await running.catch(() => {})
      return this.save(document, by)
    }
    const save = this.write(document, by).finally(() => this.saving.delete(document.name))
    this.saving.set(document.name, save)
    return save
  }

  private async write(document: Document, by?: Person): Promise<unknown> {
    const people = this.people(document.name)
    const person = by ?? people.values().next().value
    const room = this.rooms.room(document.name)
    if (!person || !room) {
      return undefined
    }
    const html = this.html.toHtml(document)
    const vector = Y.encodeStateVector(document)
    const state = { state: Buffer.from(Y.encodeStateAsUpdate(document)).toString('base64'), htmlHash: this.html.hash(html), ...(room.target.row && { version: room.target.row.version }) }
    const saved = new Map(people)
    people.clear()
    const answer = await this.api.request(room.text.host, person.cookie, room.target.iri, { method: 'PATCH', ifMatch: `"${room.target.version}"`, body: { [room.text.field]: html, collaborationStates: { [room.text.field]: state } } })
    if (ok(answer.status)) {
      await this.savedAs(document, person, vector, answer.body)
      return answer.body
    }
    saved.forEach((one, user) => people.has(user) || people.set(user, one))
    if (answer.status === 412) {
      return this.stale(document, person, html)
    }
    if (answer.status === 401 || answer.status === 403) {
      people.delete(person.user)
      await this.access.refuse(document, person.user)
      return people.size ? this.write(document) : undefined
    }
    document.broadcastStateless(encodeMessage({ type: 'failed', message: FAILED }))
    setTimeout(() => this.save(document), RETRY_MS).unref?.()
    return undefined
  }

  private async savedAs(document: Document, person: Person, vector: Uint8Array, resource: any) {
    const room = this.rooms.room(document.name)!
    const stored = await this.rooms.read(room.text, person)
    stored && this.rooms.moved(document.name, stored.target)
    this.access.saved(document)
    document.broadcastStateless(encodeMessage({ type: 'saved', vector: Buffer.from(vector).toString('base64'), resource }))
  }

  private async stale(document: Document, person: Person, html: string | null) {
    const room = this.rooms.room(document.name)!
    const stored = await this.rooms.read(room.text, person)
    if (!stored) {
      return undefined
    }
    this.rooms.moved(document.name, stored.target)
    if (this.html.same(stored.html, html)) {
      return this.write(document)
    }
    await this.outside(document, stored)
    return undefined
  }

  private people(name: string) {
    let people = this.changed.get(name)
    if (!people) {
      people = new Map()
      this.changed.set(name, people)
    }
    return people
  }
}
