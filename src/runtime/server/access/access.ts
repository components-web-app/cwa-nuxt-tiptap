// Lets in only admins the API lets edit the text, checks them again while they stay, and takes a refused admin's unsaved changes back out.
import * as Y from 'yjs'
import type { Document, Extension, onAuthenticatePayload, connectedPayload, onDisconnectPayload } from '@hocuspocus/server'
import { readTextName } from '../../co-editing/protocol'
import type { TextName } from '../../co-editing/protocol'
import type { Api } from '../api/api'
import { STATES } from '../api/api'
import { FRAGMENT } from '../html/html-document'
import { siteHost } from './site-host'

export interface Person { user: string, name?: string, cookie: string, host: string }

export interface Context { person: Person, text: TextName }

const RECHECK_MS = 15_000
const REFUSED = [401, 403, 404]

export const stateQuery = ({ iri, field }: Pick<TextName, 'iri' | 'field'>) => ({ [iri.includes('/page_data/') ? 'pageData' : 'component']: iri, field })

export const personOf = (origin: unknown) => (origin as { source?: string, connection?: { context?: Context } } | null)?.source === 'connection' ? (origin as { connection: { context: Context } }).connection.context.person : undefined

export class Refused extends Error {}

interface Held { person: Person, text: TextName, document: Document, close: () => void }

export class Access implements Extension {
  extensionName = 'cwa-access'
  private readonly held = new Map<string, Held>()
  private readonly unsaved = new Map<string, Y.UndoManager>()
  private timer?: ReturnType<typeof setInterval>

  constructor(private readonly api: Api) {}

  async onAuthenticate({ documentName, requestHeaders }: onAuthenticatePayload): Promise<Context> {
    const text = readTextName(documentName)
    const host = siteHost(requestHeaders)
    const cookie = requestHeaders.get('cookie')
    if (!text || !cookie || text.host !== host) {
      throw new Refused('Not this site\'s text')
    }
    const person = await this.person(host, cookie, text)
    if (!person) {
      throw new Refused('Not allowed to edit this text')
    }
    return { person, text }
  }

  async person(host: string, cookie: string, text: TextName): Promise<Person | undefined> {
    const [me, allowed] = await Promise.all([this.api.request(host, cookie, '/me'), this.allowed(host, cookie, text)])
    const user = me.body?.['@id']
    return me.status === 200 && typeof user === 'string' && allowed ? { user, name: me.body?.username, cookie, host } : undefined
  }

  async connected({ socketId, context, documentName, instance, connection }: connectedPayload<Context>) {
    const document = instance.documents.get(documentName)!
    this.held.set(socketId, { person: context.person, text: context.text, document, close: () => connection.close({ code: 4403, reason: 'cwa:refused' }) })
    this.trackUnsaved(document, context.person.user)
    this.timer ??= setInterval(() => this.recheck(), RECHECK_MS)
  }

  async onDisconnect({ socketId }: onDisconnectPayload<Context>) {
    this.held.delete(socketId)
  }

  saved(document: Document) {
    for (const [key, undo] of this.unsaved) {
      key.startsWith(`${document.name}\n`) && undo.clear()
    }
  }

  async refuse(document: Document, user: string) {
    for (const [socketId, held] of this.held) {
      if (held.document === document && held.person.user === user) {
        this.held.delete(socketId)
        held.close()
      }
    }
    const undo = this.unsaved.get(`${document.name}\n${user}`)
    while (undo?.canUndo()) {
      undo.undo()
    }
  }

  async recheck() {
    const checks = [...this.held.values()].map(async held => (await this.allowed(held.person.host, held.person.cookie, held.text)) || this.refuse(held.document, held.person.user))
    await Promise.all(checks)
  }

  stop() {
    clearInterval(this.timer)
    this.unsaved.forEach(undo => undo.destroy())
  }

  private async allowed(host: string, cookie: string, text: TextName) {
    const answer = await this.api.request(host, cookie, STATES, { query: stateQuery(text) })
    return !REFUSED.includes(answer.status)
  }

  private trackUnsaved(document: Document, user: string) {
    const key = `${document.name}\n${user}`
    if (this.unsaved.has(key)) {
      return
    }
    const undo = new Y.UndoManager(document.getXmlFragment(FRAGMENT), { trackedOrigins: new Set([Object]), captureTimeout: 0, captureTransaction: transaction => personOf(transaction.origin)?.user === user })
    this.unsaved.set(key, undo)
    document.on('destroy', () => {
      undo.destroy()
      this.unsaved.delete(key)
    })
  }
}
