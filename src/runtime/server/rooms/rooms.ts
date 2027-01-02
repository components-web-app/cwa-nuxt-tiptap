// Loads each text from the API when a server first opens it, keeps where its saves go, and turns away a window holding another history of it.
import * as Y from 'yjs'
import type { Document, Extension, beforeSyncPayload, onAuthenticatePayload, onLoadDocumentPayload } from '@hocuspocus/server'
import type { TextName } from '../../co-editing/protocol'
import { ROOM_MAP } from '../../co-editing/protocol'
import type { Api } from '../api/api'
import { STATES } from '../api/api'
import type { Context, Person } from '../access/access'
import { stateQuery } from '../access/access'
import type { HtmlDocument } from '../html/html-document'

export interface Target { iri: string, version: number, row?: { version: number } }

export interface Stored { target: Target, html: string | null, state?: { state: string, htmlHash: string } }

export interface Room { text: TextName, target: Target, document: Document }

export class Rooms implements Extension {
  extensionName = 'cwa-rooms'
  private readonly rooms = new Map<string, Room>()

  constructor(private readonly api: Api, private readonly html: HtmlDocument) {}

  async onAuthenticate({ token }: onAuthenticatePayload) {
    return { lineage: token }
  }

  async onLoadDocument({ documentName, document, context }: onLoadDocumentPayload<Context>) {
    const stored = await this.read(context.text, context.person)
    if (!stored) {
      throw new Error('The text could not be read')
    }
    const state = stored.state?.htmlHash === this.html.hash(stored.html) ? stored.state.state : undefined
    Y.applyUpdate(document, state ? Buffer.from(state, 'base64') : this.html.seed(stored.html))
    document.getMap(ROOM_MAP).get('lineage') || document.transact(() => document.getMap(ROOM_MAP).set('lineage', this.html.hash(stored.html)), this)
    this.rooms.set(documentName, { text: context.text, target: stored.target, document })
  }

  async afterUnloadDocument({ documentName }: { documentName: string }) {
    this.rooms.delete(documentName)
  }

  async beforeSync({ document, context, connection }: beforeSyncPayload<Context & { lineage?: string }>) {
    const lineage = document.getMap(ROOM_MAP).get('lineage')
    if (context.lineage && context.lineage !== lineage) {
      connection.close({ code: 4409, reason: 'cwa:lineage' })
      throw new Error('This window holds another history of the text')
    }
  }

  room(name: string) {
    return this.rooms.get(name)
  }

  moved(name: string, target: Target) {
    const room = this.rooms.get(name)
    room && (room.target = target)
  }

  open(host: string, iri: string) {
    return [...this.rooms.values()].filter(room => room.text.host === host && room.text.iri === iri)
  }

  async read(text: TextName, person: Person): Promise<Stored | undefined> {
    const live = await this.api.request(text.host, person.cookie, text.iri, { query: { published: 'true' } })
    const draft = typeof live.body?.draftResource === 'string' ? await this.api.request(text.host, person.cookie, live.body.draftResource) : undefined
    const item = draft?.status === 200 ? draft.body : live.status === 200 ? live.body : undefined
    if (!item) {
      return undefined
    }
    const target: Target = { iri: item['@id'], version: Number(item._metadata?.version) }
    const rows = await this.api.request(text.host, person.cookie, STATES, { query: stateQuery({ iri: target.iri, field: text.field }) })
    const row = rows.body?.member?.[0]
    const rowVersion = Number(row?._metadata?.version)
    return {
      target: { ...target, ...(Number.isSafeInteger(rowVersion) && { row: { version: rowVersion } }) },
      html: item[text.field] ?? null,
      ...(typeof row?.state === 'string' && typeof row?.htmlHash === 'string' && { state: { state: row.state, htmlHash: row.htmlHash } }),
    }
  }
}
