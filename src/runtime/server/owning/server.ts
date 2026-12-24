// One server of a site that co-edits: its relay for every text it holds connections to, its proxy for an owner's requests, and an owner for each text whose lease it holds.
import { createProxy } from '../saving/proxy'
import { createBus } from './bus'
import { createOwner } from './owner'
import type { Owner, OwnerHooks, OwnerTexts } from './owner'
import { createRelay } from './relay'
import type { RelayHooks } from './relay'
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
  openRoom: OpenRoom
  texts: OwnerTexts
  origin: unknown
  connectionOf: (origin: unknown) => string | undefined
  ownerHooks?: (text: Text) => OwnerHooks
  relayHooks?: RelayHooks
}

export async function createOwningServer({ site, server, redis, subscriber, clock, apiUrl, fetch, openRoom, texts, origin, connectionOf, ownerHooks = () => ({}), relayHooks }: OwningServerDeps) {
  const bus = createBus(redis, subscriber)
  const owners = new Map<string, Owner>()

  function own(text: Text) {
    const id = namesOf(text).id
    if (owners.has(id)) {
      return
    }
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
      origin,
      here: () => relay.holders(text),
      hooks: {
        ...hooks,
        released: () => {
          forget()
          hooks.released?.()
        },
        stoodDown: () => {
          forget()
          hooks.stoodDown?.()
        },
      },
    })
    owners.set(id, owner)
    owner.take().then(won => won || forget(), forget)
  }

  const relay = await createRelay({ site, server, bus, redis, clock, apiUrl, fetch, connectionOf, origin, own, hooks: relayHooks })
  const proxy = await createProxy({ bus, clock, site, server, local: relay.run })

  return {
    relay,
    own,
    owner: (text: Text) => owners.get(namesOf(text).id),
  }
}

export type OwningServer = Awaited<ReturnType<typeof createOwningServer>>
