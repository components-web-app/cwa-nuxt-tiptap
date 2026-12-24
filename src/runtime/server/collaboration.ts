// Makes the site's own Hocuspocus: holds each open text, saves it only as somebody connected who typed in it, holding each cookie no longer than its connection, and sends its windows on once its version moved to a draft or ended.
import { Hocuspocus } from '@hocuspocus/server'
import { Logger } from '@hocuspocus/extension-logger'
import type { Connection, Document } from '@hocuspocus/server'
import { useNitroApp, useRuntimeConfig } from '#imports'
import type { $Fetch } from 'ofetch'
import { createFieldApi } from './saving/api'
import { createSharedField, retried, statusOf, TextEnded } from './text/shared-field'
import type { EndedFor } from './text/shared-field'
import { createTexts } from './text/text'
import configs from '#tiptap-server-config'
import { createCwaServerFetch } from '@cwa/nuxt/server'
import { createAccess, personKey, RECHECK_MS } from './access/access'
import { reportedSave, reportFailed } from './saving/reported-save'
import { actAs, NobodyToSaveAs, saveAs, whoTyped } from './saving/save-as'
import { createTyping } from './saving/typing'
import { createStopping } from './saving/stopping'
import { createHolding } from './saving/holding'
import { createBusyHold } from './saving/busy-hold'
import { HOLD_REASONS } from '../co-editing/records'
import type { HoldReason } from '../co-editing/records'
import { createRecords, viewOf, waitsIn } from './text/records'
import { createServerStates, leave, mineOf, serversOf, setMine, whileSaving } from './text/server-state'
import type { Erased, ServerStates } from './text/server-state'
import { decodeUpdate, encodeUpdate } from './text/encoded-update'
import { createJoinThrottle } from './access/join-throttle'
import { hostname } from 'node:os'
import * as Y from 'yjs'
import { collaborationLogOn, createCollaborationLog } from './collaboration-log'
import { linkServers } from './linking/linked-servers'
import type { createRecordsLink } from './linking/records-link'
import { textFor } from './access/site-host'
import type { CwaCollaborationRequest } from './access/site-host'
import { ENDED, ENDED_REASON, MOVED_REASON, readSharedTextName } from '../co-editing/shared-text'
import { refuse } from './access/refuse'
import { limitMessages } from './text/message-limit'
import { coalesce } from './text/coalesce'

const ELSEWHERE_MS = 8_000
const REFRESH_GAP_MS = 1000

interface Person { key: string, cookie: string, host: string, iri: string, field: string }

export type Collaboration = ReturnType<typeof createCollaboration>

export function createCollaboration() {
  const texts = createTexts(configs)
  const ORIGIN = { source: 'local' as const }
  const FLUSH = { source: 'local' as const }
  const LEAVING = { source: 'local' as const }
  const fields = new WeakMap<Document, ReturnType<typeof createSharedField>>()
  const retries = new WeakMap<Document, number>()
  const reasons = new WeakMap<Document, string>()
  const warned = new WeakSet<Document>()
  const typing = createTyping<Document>()
  const windowsOf = new WeakMap<Person, Set<number>>()
  const typedOn = new WeakMap<Document, Map<number, Connection>>()
  const typedHere = (document: Document, connection: Connection, window: number) => typedOn.get(document)?.get(window) === connection
  const claimed = new WeakMap<Document, Map<number, string>>()
  const outcomes = new WeakMap<Document, { saved?: unknown, failed?: number }>()
  const busy = new WeakMap<Document, ReturnType<typeof createBusyHold<object>>>()
  const recordsOf = new WeakMap<Document, Y.Doc>()
  const statesOfText = new WeakMap<Document, ServerStates>()
  const leaving = new WeakMap<Document, () => void>()
  const refreshes = new WeakMap<Document, (connection: Connection) => Promise<void>>()
  const flushing = new WeakSet<Connection>()

  const stopping = createStopping<Document>({ name: document => document.name, unsaved: document => !!fields.get(document)?.unsaved() })
  const settings = useRuntimeConfig().cwa
  const log = createCollaborationLog({ enabled: collaborationLogOn(settings?.collaborationLog), host: hostname() })
  let redis = false
  let catchUp: ((name: string, doc: Document) => Promise<number[]>) | undefined
  let recordsLink: ReturnType<typeof createRecordsLink> | undefined

  async function siteHeaders(host: string) {
    const request: CwaCollaborationRequest = { host, headers: {} }
    await useNitroApp().hooks.callHook('cwa:collaboration:request', request)
    return request.headers
  }

  function apiFor(host: string) {
    return createFieldApi(cookie => createCwaServerFetch({ cookie }) as $Fetch, () => siteHeaders(host))
  }

  function connected(): Person[] {
    return [...collaboration.documents.values()].flatMap(document => document.getConnections().map(connection => connection.context as Person))
  }

  function connectionsOf(document: Document, key: string) {
    return document.getConnections().filter(connection => connection.context.key === key)
  }

  function sendAway(key: string) {
    for (const document of collaboration.documents.values()) {
      connectionsOf(document, key).forEach(refuse)
      document.saveMutex.runExclusive(() => typing.drop(key, document)).then(() => forgetTypedIfSaved(document))
    }
  }

  function forgetTypedIfSaved(document: Document) {
    const states = statesOfText.get(document)
    states && mineOf(states).typed.length && !fields.get(document)?.unsaved() && setMine(states, { typed: [], erased: [] })
  }

  // Each person is asked about again with their own cookie, for a text they joined, so the API answers for them as it
  // did when they joined: refused once they are signed out, no longer an admin or their session has ended.
  const access = createAccess<Person>({
    check: ({ cookie, host, iri, field }) => apiFor(host).state(cookie, iri, field),
    refuse: sendAway,
  })

  function here(document: Document) {
    return document.getConnections().map(connection => connection.context as Person)
  }

  async function asThem<T>(person: Person, act: (cookie: string) => Promise<T>) {
    return person.cookie ? actAs(person, { confirm: who => access.confirm(who), sendAway }, act) : undefined
  }

  async function saveAsTypist(document: Document, last: Partial<Person> | undefined) {
    const all = (message: string) => document.broadcastStateless(message)
    await access.confirmAll(whoTyped(typing.typed(document), here(document), last)).catch((error) => {
      reportFailed({ all, own: all }, error)
      throw error
    })
    const report = <R>(person: Person, save: () => Promise<R>) => reportedSave({
      all,
      own: message => connectionsOf(document, person.key).forEach(connection => connection.sendStateless(message)),
    }, save)
    return saveAs(typing.typed(document), here(document), last, { confirm: person => access.confirm(person), sendAway, report }, async (cookie) => {
      const saved = typing.saving(document)
      const states = statesOfText.get(document)!
      return whileSaving(states, async () => {
        const item = await fields.get(document)!.save(cookie)
        saved()
        setMine(states, { typed: [], erased: [] })
        return item
      })
    })
  }

  function storeAs(document: Document, lastContext?: Person, origin: typeof ORIGIN = ORIGIN) {
    return collaboration.storeDocumentHooks(document, { instance: collaboration, clientsCount: document.getConnectionsCount(), document, documentName: document.name, lastContext, lastTransactionOrigin: origin }, true)
  }

  function waitingElsewhere(states: ServerStates) {
    const waited = new Map(serversOf(states).filter(({ saving, typed }) => saving || typed.length > 0).map(({ server, saving, typed }) => [server, { typed, saved: false, saving }]))
    return () => serversOf(states).some(({ server, saving, typed }) => {
      const wait = waited.get(server)
      if (!wait) {
        return false
      }
      wait.saved ||= wait.saving && !saving
      wait.saving = saving
      return saving || (!wait.saved && wait.typed.some(window => typed.includes(window)))
    })
  }

  function savedElsewhere(document: Document) {
    const states = statesOfText.get(document)
    const unsaved = states && waitingElsewhere(states)
    return new Promise<void>((resolve) => {
      const done = () => {
        if (!unsaved || !unsaved()) {
          clearTimeout(timer)
          states?.off('change', done)
          resolve()
        }
      }
      const timer = setTimeout(() => {
        states?.off('change', done)
        resolve()
      }, ELSEWHERE_MS)
      states?.on('change', done)
      done()
    })
  }

  async function flushFor(document: Document, connection: Connection, id: string) {
    outcomes.delete(document)
    flushing.add(connection)
    try {
      const caughtUp = recordsLink?.catchUp(document.name, recordsOf.get(document)!)
      await storeAs(document, connection.context, FLUSH)
      await caughtUp
      await savedElsewhere(document)
      const field = fields.get(document)
      field?.newer() && !field.finished() && await document.saveMutex.runExclusive(() => asThem(connection.context as Person, cookie => field.refresh(cookie))).catch(ignoreEnded)
      const outcome = outcomes.get(document) ?? (field?.unsaved() ? { failed: 0 } : { saved: field?.stored() })
      connection.sendStateless(JSON.stringify({ flushed: id, ...outcome }))
    }
    finally {
      flushing.delete(connection)
      closeIfFinished(document)
    }
  }

  function ignoreEnded(error: unknown) {
    if (!(error instanceof TextEnded)) {
      throw error
    }
  }

  function reasonOf(document: Document) {
    return fields.get(document)?.finished()?.movedTo ? MOVED_REASON : ENDED_REASON
  }

  function closeIfFinished(document: Document) {
    const states = statesOfText.get(document)
    if (!fields.get(document)?.finished() || (states && mineOf(states).saving)) {
      return
    }
    const reason = reasonOf(document)
    document.getConnections().filter(connection => !flushing.has(connection)).forEach(connection => connection.close({ code: ENDED, reason }))
    document.getConnectionsCount() || collaboration.unloadDocument(document)
  }

  function sendOn(document: Document, message: (connection: Connection) => Record<string, unknown>) {
    document.flush().getConnections().forEach((connection) => {
      connection.readOnly = true
      connection.sendStateless(JSON.stringify(message(connection)))
    })
  }

  function moved(document: Document, to: string) {
    log('moved', { document: document.name, to })
    sendOn(document, () => ({ moved: to }))
    closeIfFinished(document)
  }

  function ended(document: Document, typed: EndedFor[]) {
    log('ended', { document: document.name })
    sendOn(document, (connection) => {
      const mine = typed.find(({ window }) => typedHere(document, connection, window))
      return { ended: true, ...mine && { mine: mine.mine ?? '' } }
    })
    closeIfFinished(document)
  }

  function nobodyToSaveAs(document: Document) {
    const field = fields.get(document)
    if (!field?.unsaved()) {
      const stored = field?.stored()
      stored && document.broadcastStateless(JSON.stringify({ saved: stored }))
      log('unchanged', { document: document.name })
      return
    }
    log('unsaved', { document: document.name })
    warned.has(document) || !document.getConnectionsCount() || console.warn(`[@cwa/nuxt-tiptap] Nobody who typed in ${document.name} is still connected to save it as: the typing stays in the text for the next save of somebody who types there.`)
    warned.add(document)
  }

  function letGo(document: Document) {
    fields.get(document)?.unsaved() && console.warn(`[@cwa/nuxt-tiptap] Nobody who typed in ${document.name} came back to save it as: the typing is lost as the text unloads.`)
  }

  function viewFor(document: Document) {
    const states = statesOfText.get(document)
    return JSON.stringify({ records: states ? viewOf(recordsOf.get(document)!, states) : { waits: false, typed: [] } })
  }

  function merged(entry: Erased | undefined, ds: Uint8Array) {
    return entry ? Y.mergeUpdates([decodeUpdate(entry.ds), ds]) : ds
  }

  function keepRecordsApart(document: Document, records: Y.Doc, states: ServerStates) {
    let viewing = false
    let sent = ''
    const show = () => {
      viewing || queueMicrotask(() => {
        viewing = false
        const view = viewFor(document)
        view !== sent && document.flush().getConnections().forEach(connection => connection.sendStateless(view))
        sent = view
      })
      viewing = true
    }
    records.on('update', show)
    states.on('change', show)
    document.on('update', (update: Uint8Array, origin: unknown) => {
      if ((origin as { source?: string } | null)?.source !== 'connection') {
        return
      }
      const { from, to } = Y.parseUpdateMeta(update)
      const erasing = Y.decodeUpdate(update).ds.clients.size && !waitsIn(records, states) ? [...document.getClients((origin as { connection: Connection }).connection)] as number[] : []
      const typed = [...to].filter(([client, clock]) => clock > (from.get(client) ?? 0)).map(([client]) => client)
      const on = typedOn.get(document) ?? new Map<number, Connection>()
      typedOn.set(document, on)
      typed.forEach(client => on.has(client) || on.set(client, (origin as { connection: Connection }).connection))
      const held = mineOf(states)
      const next = [...new Set([...held.typed, ...typed, ...erasing])]
      const ds = erasing.length ? Y.diffUpdate(update, Y.encodeStateVectorFromUpdate(update)) : undefined
      const erased = ds ? [...held.erased.filter(({ window }) => !erasing.includes(window)), ...erasing.map(window => ({ window, ds: encodeUpdate(merged(held.erased.find(entry => entry.window === window), ds)) }))] : held.erased
      ;(next.length > held.typed.length || ds) && setMine(states, { typed: next, erased })
    })
  }

  const holding = createHolding<Document>({ idle: document => !document.getConnectionsCount(), unload: document => collaboration.unloadDocument(document) })

  // Each field on a page joins once over the tab's socket, so an office behind one address whose admins were signed
  // out needs room: 300 failed joins a minute is about ten of them reloading a thirty-field page each minute.
  const joins = createJoinThrottle({ limit: 300, windowMs: 60_000 })

  const collaboration = new Hocuspocus({
    quiet: true,
    extensions: [limitMessages(), access.extension, ...(import.meta.dev ? [new Logger()] : [])],
    debounce: 500,
    maxDebounce: 2000,
    async onAuthenticate({ requestHeaders, documentName, context }) {
      const text = textFor(documentName, requestHeaders)
      const cookie = requestHeaders.get('cookie')
      const key = text && cookie ? personKey(text.host, cookie) : ''
      try {
        return await joins.join((context as { address: string }).address, async () => {
          if (!text || !cookie) {
            throw new Error('Refused')
          }
          await apiFor(text.host).state(cookie, text.iri, text.field)
          const person: Person = { key, cookie, ...text }
          access.letIn(person)
          return person
        }, connected().some(person => person.key === key))
      }
      catch (error) {
        const cause = (error as Error).cause
        log('refused', { document: documentName, status: statusOf(cause), then: cause ? 'not let in' : 'not let in after too many failed joins from its address' })
        throw error
      }
    },
    async connected({ documentName, context, connection }) {
      log('opened', { document: documentName, redis })
      const document = collaboration.documents.get(documentName)
      const finished = document && fields.get(document)?.finished()
      if (document && finished) {
        connection.readOnly = true
        connection.sendStateless(JSON.stringify(finished.movedTo ? { moved: finished.movedTo } : { ended: true }))
        connection.close({ code: ENDED, reason: reasonOf(document) })
        return
      }
      document && connection.sendStateless(viewFor(document))
      document && typing.typed(document).includes((context as Person).key) && storeAs(document, context as Person)
    },
    async onDisconnect({ document, documentName, context }) {
      const person = context as Person
      const open = document.getConnections()
      const on = typedOn.get(document)
      on?.forEach((connection, client) => open.includes(connection) || on.delete(client))
      busy.get(document)?.close(person)
      const windows = [...windowsOf.get(person) ?? []]
      windows.length && fields.get(document)?.left(windows)
      !connectionsOf(document, person.key).length && typing.typed(document).includes(person.key) && await storeAs(document, person, LEAVING)
      connected().some(other => other.key === person.key) || access.forget(person.key)
      person.cookie = ''
      log('closed', { document: documentName, redis })
    },
    async beforeUnloadDocument({ documentName }) {
      const document = collaboration.documents.get(documentName)
      if (!document) {
        return
      }
      if (!collaboration.isShuttingDown && !fields.get(document)?.finished() && (retries.has(document) || (typing.typed(document).length && holding.holds(document)))) {
        throw new Error()
      }
      holding.forget(document)
      busy.get(document)?.stop()
      collaboration.isShuttingDown ? stopping.unloading(document) : letGo(document)
      typing.forget(document)
      leaving.get(document)?.()
    },
    async afterUnloadDocument({ documentName }) {
      log('unloaded', { document: documentName, held: access.size() })
    },
    async onLoadDocument({ document, documentName, context }) {
      const { host, iri, field } = readSharedTextName(documentName)!
      const records = createRecords()
      const states = createServerStates(records)
      recordsOf.set(document, records)
      statesOfText.set(document, states)
      const unlink = recordsLink?.link(documentName, records, states)
      let left = false
      const leaveText = () => {
        left || leave(states, unlink)
        left = true
      }
      leaving.set(document, leaveText)
      document.on('destroy', () => {
        leaveText()
        records.destroy()
      })
      const shared = createSharedField(document, iri, field, apiFor(host), texts, ORIGIN, {
        refused: status => log('refused', { document: documentName, status, then: 'read again and retried' }),
        outside: () => log('outside-change', { document: documentName }),
        windows: () => [...document.awareness.getStates().keys()],
        catchUp: async () => await catchUp?.(documentName, document) ?? [],
        records,
        states,
        moved: to => moved(document, to),
        ended: typed => ended(document, typed),
      })
      keepRecordsApart(document, records, states)
      await recordsLink?.catchUp(documentName, records)
      await shared.load((context as Person).cookie)
      busy.set(document, createBusyHold<object>(states, {
        free: () => typing.typed(document).length && storeAs(document),
        held: () => typing.typed(document).length && storeAs(document, undefined, FLUSH),
      }))
      typing.watch(document, () => shared.waiting(), (origin) => {
        (origin as { connection?: Connection }).connection?.sendStateless(JSON.stringify({ takenOut: true }))
        forgetTypedIfSaved(document)
      })
      fields.set(document, shared)
    },
    async onStoreDocument(payload) {
      const { document, lastContext, lastTransactionOrigin } = payload
      const held = busy.get(document)
      if (held && !held.saves() && lastTransactionOrigin !== FLUSH && lastTransactionOrigin !== LEAVING) {
        return
      }
      lastTransactionOrigin === FLUSH && held?.flushed()
      log('saving', { document: document.name })
      try {
        const saved = await saveAsTypist(document, lastContext as Partial<Person> | undefined)
        outcomes.set(document, { saved })
        log('saved', { document: document.name, version: saved._metadata?.version })
        retries.delete(document)
        reasons.delete(document)
        warned.delete(document)
        closeIfFinished(document)
      }
      catch (error) {
        if (error instanceof TextEnded) {
          retries.delete(document)
          outcomes.set(document, { failed: 404 })
          closeIfFinished(document)
          return
        }
        if (error instanceof NobodyToSaveAs) {
          retries.delete(document)
          nobodyToSaveAs(document)
          return
        }
        outcomes.set(document, { failed: statusOf(error) ?? 0 })
        const tries = (retries.get(document) ?? 0) + 1
        retries.set(document, tries)
        const reason = (error as { reason?: string }).reason
        log('failed', { document: document.name, status: statusOf(error) ?? 0, tries, reason: reason !== reasons.get(document) ? reason : undefined })
        reason && reasons.set(document, reason)
        retried(error) && setTimeout(() => {
          !collaboration.isShuttingDown && collaboration.documents.get(document.name) === document && collaboration.storeDocumentHooks(document, payload, true)
        }, Math.min(500 * 2 ** tries, 15_000)).unref()
        throw error
      }
    },
    async onAwarenessUpdate({ document, connection, added, updated }) {
      const context = connection?.context as Person | undefined
      if (context) {
        const windows = windowsOf.get(context) ?? new Set<number>()
        windowsOf.set(context, windows)
        const owners = claimed.get(document) ?? new Map<number, string>()
        claimed.set(document, owners)
        ;[...added, ...updated].forEach((client) => {
          owners.has(client) || owners.set(client, context.key)
          owners.get(client) === context.key && windows.add(client)
        })
      }
    },
    async onStateless({ payload, document, connection }) {
      try {
        if (payload === 'refresh') {
          refreshes.has(document) || refreshes.set(document, coalesce(asker => document.saveMutex.runExclusive(() => asThem(asker.context as Person, cookie => fields.get(document)!.refresh(cookie))).then(() => {}, ignoreEnded), REFRESH_GAP_MS, asker => !!(asker.context as Person).cookie))
          await refreshes.get(document)!(connection)
        }
        else {
          const { keep, theirs, client, hold, flush } = JSON.parse(payload) as { keep?: string, theirs?: string, client?: number, hold?: unknown, flush?: unknown }
          const windows = [...windowsOf.get(connection.context as Person) ?? []]
          theirs && typeof client === 'number' && windows.includes(client) && fields.get(document)!.useTheirs(theirs, client)
          if (typeof flush === 'string') {
            await flushFor(document, connection, flush)
          }
          else if (hold === false || HOLD_REASONS.includes(hold as HoldReason)) {
            busy.get(document)?.ask(connection.context, hold as HoldReason | false)
            hold && await access.confirm(connection.context as Person, true) && busy.get(document)?.take(connection.context, hold as HoldReason)
          }
          const kept = keep && await document.saveMutex.runExclusive(() => asThem(connection.context as Person, cookie => fields.get(document)!.keepMine(cookie, keep, windows, { source: 'local', context: connection.context })))
          kept && log('outside-kept', { document: document.name })
        }
      }
      catch (error) {
        console.warn(`[@cwa/nuxt-tiptap] What a window asked of ${document.name} could not be done (${statusOf(error) ?? (error as Error).message}).`)
      }
    },
  })

  const linked = linkServers(collaboration, settings ?? {}, {
    warn: (message) => {
      console.warn(`[@cwa/nuxt-tiptap] ${message}`)
      log(message.startsWith('Redis is back') ? 'redis-back' : 'redis-lost')
    },
    retryStore: ({ documentName, document }) => {
      const loaded = collaboration.documents.get(documentName)
      loaded === document && storeAs(loaded)
    },
    back: () => [...collaboration.documents.values()].forEach((document) => {
      fields.get(document)?.redisBack()
      recordsLink?.catchUp(document.name, recordsOf.get(document)!).then(() => fields.get(document)?.caughtUp())
    }),
    answeredCatchUp: (name) => {
      const document = collaboration.documents.get(name)
      document && fields.get(document)?.answeredCatchUp()
    },
  }).then((on) => {
    redis = !!on
    catchUp = on?.catchUp
    recordsLink = on?.records
    on && log('redis-on')
  }, (error) => {
    console.warn('[@cwa/nuxt-tiptap] Redis could not be set up; each server carries on alone.', (error as Error).message)
  })

  const rechecks = setInterval(() => {
    access.recheck(connected())
  }, RECHECK_MS / 3)
  rechecks.unref()

  return {
    hocuspocus: collaboration,
    records: (document: Document) => recordsOf.get(document),
    states: (document: Document) => statesOfText.get(document),
    linked,
    async stop() {
      clearInterval(rechecks)
      const nitroWaits = Number.parseInt(process.env.NITRO_SHUTDOWN_TIMEOUT || '', 10) || 30_000
      await stopping.stop(() => {
        const destroyed = collaboration.destroy()
        collaboration.documents.forEach(document => collaboration.unloadDocument(document))
        return destroyed
      }, () => [...collaboration.documents.values()], nitroWaits * 2 / 3, (names) => {
        console.warn(`[@cwa/nuxt-tiptap] The server stopped before saving what was typed in ${names.join(', ')}${redis ? '; a linked server where someone still edits a text saves it' : ''}.`)
      })
    },
  }
}
