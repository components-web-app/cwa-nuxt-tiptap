// One server of a site that co-edits: its relay for every text it holds connections to, whose writes it signs when the site has a key, its proxy for an owner's requests, and an owner for each text whose lease it holds, the text taken again at once if its lease is free when its owner stands down, and when an outranked owner has raised the term counter and freed the lease, only above the term it heard.
import type { KeyObject } from 'node:crypto'
import { createProxy } from '../saving/proxy'
import { createBus } from './bus'
import { createSaver } from '../saving/saver'
import { createPipeline } from '../operations/pipeline'
import { createOwner } from './owner'
import type { Owner, OwnerHooks } from './owner'
import type { OwnerTexts } from './core'
import type { StateBlobs } from '../text/state-blob'
import { createRelay } from '../relay/relay'
import type { RelayHooks, WindowPorts } from '../relay/relay'
import type { ConnectionOf } from '../saving/unsaved'
import { namesOf } from './names'
import type { Text } from './names'
import type { ApiFetch, Clock, OpenRoom, Redis, Subscriber } from './ports'

export interface OwningServerDeps {
  site: string
  server: string
  redis: Redis
  subscriber: Subscriber
  clock: Clock
  apiUrl: string
  fetch: ApiFetch
  contributorsKey?: KeyObject
  openRoom: OpenRoom
  texts: OwnerTexts
  blobs: StateBlobs
  origin: unknown
  lone: boolean
  connectionOf: ConnectionOf
  ownerHooks?: (text: Text) => OwnerHooks
  relayHooks?: RelayHooks
  windows?: WindowPorts
}

export async function createOwningServer({ site, server, redis, subscriber, clock, apiUrl, fetch, contributorsKey, openRoom, texts, blobs, origin, lone, connectionOf, ownerHooks = () => ({}), relayHooks, windows }: OwningServerDeps) {
  const bus = createBus(redis, subscriber, clock)
  const owners = new Map<string, Owner>()
  const floors = new Map<string, number>()

  function own(text: Text) {
    const id = namesOf(text).id
    if (owners.has(id)) {
      return
    }
    const above = floors.get(id)
    floors.delete(id)
    const hooks = ownerHooks(text)
    const forget = () => owners.get(id) === owner && owners.delete(id)
    const owner: Owner = createOwner({
      text,
      server,
      bus,
      redis,
      clock,
      openRoom,
      proxy,
      texts,
      blobs,
      origin,
      lone,
      saver: createSaver,
      pipeline: createPipeline,
      above,
      here: () => relay.holders(text),
      local: message => relay.heardLocal(text, message),
      hooks: {
        ...hooks,
        released: () => {
          forget()
          hooks.released?.()
        },
        stoodDown: (outranked) => {
          forget()
          hooks.stoodDown?.(outranked)
          outranked === undefined && relay.ownerGone(text)
        },
        retake: (heard) => {
          floors.set(id, heard)
          relay.ownerGone(text)
        },
      },
    })
    owners.set(id, owner)
    owner.take().then(won => won || forget(), forget)
  }

  const relay = await createRelay({ site, server, bus, redis, clock, apiUrl, fetch, contributorsKey, connectionOf, own, toOwner: (text, message) => owners.get(namesOf(text).id)?.heardLocal(message), windows, hooks: relayHooks })
  const proxy = await createProxy({ bus, clock, site, server, local: relay.run })

  return {
    relay,
    own,
    owner: (text: Text) => owners.get(namesOf(text).id),
  }
}

export type OwningServer = Awaited<ReturnType<typeof createOwningServer>>
