// The site's co-editing server: builds its services once and hands them the connections and requests they serve.
import { Hocuspocus } from '@hocuspocus/server'
import type { Extension } from '@hocuspocus/server'
import { Redis } from '@hocuspocus/extension-redis'
import type { OpRequest } from '../co-editing/protocol'
import { textName } from '../co-editing/protocol'
import type { CwaTipTapConfig } from '../editor/config'
import { Api } from './api/api'
import type { ApiOptions } from './api/api'
import { Access } from './access/access'
import { HtmlDocument } from './html/html-document'
import { Rooms } from './rooms/rooms'
import { Saver } from './saving/saver'
import { Operations } from './operations/operations'

export interface CollaborationOptions {
  api: ApiOptions
  configs: CwaTipTapConfig[]
  redis?: { url: string, password?: string }
}

export type OpAnswer = { done: true, resource?: unknown } | { refused: true }

export class CollaborationServer {
  readonly hocuspocus: Hocuspocus
  private readonly access: Access
  private readonly rooms: Rooms
  private readonly saver: Saver
  private readonly operations: Operations

  constructor(options: CollaborationOptions) {
    const api = new Api(options.api)
    const html = new HtmlDocument(options.configs)
    this.access = new Access(api)
    this.rooms = new Rooms(api, html)
    this.saver = new Saver(api, html, this.rooms, this.access, (document, stored) => this.operations.outside(document, stored))
    this.operations = new Operations(this.rooms, this.saver, html)
    const linked: Extension[] = options.redis ? [new Redis(redisOptions(options.redis))] : []
    this.hocuspocus = new Hocuspocus({ quiet: true, debounce: 500, maxDebounce: 2000, extensions: [...linked, this.access, this.rooms, this.saver] })
  }

  async operate(host: string, cookie: string, request: OpRequest): Promise<OpAnswer> {
    const field = 'field' in request ? request.field : this.rooms.open(host, request.iri)[0]?.text.field
    if (!field) {
      return { done: true }
    }
    const person = await this.access.person(host, cookie, { host, iri: request.iri, field })
    if (!person) {
      return { refused: true }
    }
    if (request.action === 'keep' || request.action === 'save') {
      const room = this.rooms.room(textName({ host, iri: request.iri, field: request.field }))
      if (!room) {
        return { done: true }
      }
      return request.action === 'keep' ? (await this.operations.keep(person, room, request.html), { done: true }) : { done: true, resource: await this.saver.save(room.document, person) }
    }
    await (request.step === 'begin' ? this.operations.begin(person, request.iri, request.action) : this.operations.end(person, request.iri, request.action))
    return { done: true }
  }

  async stop() {
    this.access.stop()
    await Promise.all([...this.hocuspocus.documents.values()].map(document => this.saver.save(document)))
    await this.hocuspocus.destroy()
  }
}

function redisOptions({ url, password }: { url: string, password?: string }) {
  const parsed = new URL(url)
  return { host: parsed.hostname, port: Number(parsed.port || 6379), options: { password: password || decodeURIComponent(parsed.password) || undefined, db: Number(parsed.pathname.slice(1) || 0), tls: parsed.protocol === 'rediss:' ? {} : undefined } }
}
