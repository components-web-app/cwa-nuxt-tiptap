import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { createSavingWorld, isWrite, texts } from '../../../../test/utils/saving-world'
import type { SavingWorld } from '../../../../test/utils/saving-world'
import type { SaveInput, SaveOutcome, Pipeline } from './core'
import { deleteDraft, docOf, DRAFT, LIVE, publish, restore, ROOM } from '../../../../test/utils/ops-core'
import type { OpsWorld } from '../../../../test/utils/ops-core'
import { ready } from '../../../../test/utils/ops-run'
import { createOwnerSite, LIVE as SITE_LIVE, rowFor, SITE } from '../../../../test/utils/owner-site'
import type { Call } from '../../../../test/utils/owner-site'
import type { FakeApiOptions } from '../../../../test/utils/fake-cwa-api'
import { ACTING_MS, LEASE_MS } from './lease'

const GEN = `${SITE}:gen:${SITE_LIVE}#html`
const COMPACT = `${SITE}:compact:${SITE_LIVE}#html`
const stores = (html: string) => html.replace(' evil', '')

function edited(world: SavingWorld, html: string): SaveInput {
  const fork = new Y.Doc({ gc: false })
  Y.applyUpdate(fork, Y.encodeStateAsUpdate(world.doc))
  const from = Y.encodeStateVector(fork)
  fork.transact(() => texts.replace(fork, html))
  return { ...world.input(fork), edit: Y.encodeStateAsUpdate(fork, from) }
}

interface Save { options?: Parameters<typeof createSavingWorld>[0], before?: (world: SavingWorld) => Promise<unknown>, run: (world: SavingWorld) => Promise<SaveOutcome> }

const saves: Record<string, Save> = {
  'a first save, which makes the draft': { run: (world) => {
    world.write('<p>Start more</p>')
    return world.save()
  } },
  'a save to the draft': { before: (world) => {
    world.write('<p>Start more</p>')
    return world.save()
  }, run: (world) => {
    world.write('<p>Start more again</p>')
    return world.save()
  } },
  'a save the API cleans, its row written again': { options: { stores }, run: (world) => {
    world.write('<p>Start evil words</p>')
    return world.save()
  } },
  'a save carrying an op\'s edit, the API cleaning it': { options: { stores }, run: world => world.saveInput(edited(world, '<p>Start evil edit</p>')) },
  'a save refused for a version moved on, read again and sent again': { before: (world) => {
    world.write('<p>Start more</p>')
    return world.save()
  }, run: (world) => {
    world.api.conflicts = 1
    world.write('<p>Start more again</p>')
    return world.save()
  } },
  'a save with no answer, read back': { run: (world) => {
    world.fault(isWrite, 'lands-lost')
    world.write('<p>Start more</p>')
    return world.save()
  } },
  'a save carrying an op\'s edit with no answer, read back and sent again': { run: (world) => {
    world.fault(isWrite, 'lost')
    return world.saveInput(edited(world, '<p>Start edited</p>'))
  } },
}

async function standingDownAt(save: Save, at: number) {
  const world = await createSavingWorld(save.options)
  await save.before?.(world)
  world.standDownAt(at)
  const outcome = await save.run(world).catch((error: unknown) => `threw ${String(error)}`)
  const stood = world.stoodDown()
  return stood && { at, outcome, ...stood }
}

const keepOf = (world: OpsWorld, html: string) => {
  const copy = docOf(world.room.saved.y)
  copy.transact(() => texts.replace(copy, html))
  return { kind: 'keep' as const, room: ROOM, update: Y.encodeStateAsUpdate(copy), seen: Y.encodeSnapshot(Y.snapshot(docOf(world.room.saved.y))) }
}

interface Op { draft?: boolean, run: (world: OpsWorld, pipeline: Pipeline) => void }

const ops: Record<string, Op> = {
  'a restore': { run: world => world.start(restore()) },
  'a publish': { draft: true, run: world => world.start(publish()) },
  'a delete of the draft': { draft: true, run: world => world.start(deleteDraft()) },
  'a keep mine': { run: world => world.start(keepOf(world, '<p>Mine</p>'), { server: 'b', conn: 'b-keeper' }) },
  'a refusal': { run: (world, pipeline) => {
    world.peers.get('a')!.type('<p>Start word</p>')
    pipeline.refuse('a1', [1], new Uint8Array(), new Uint8Array())
  } },
  'a change from outside': { run: (_world, pipeline) => pipeline.outside({ gone: false, iri: LIVE, draft: false, version: 2, html: '<p>Theirs</p>', row: undefined, item: {} }) },
  'a change from outside found after its write was refused': { run: (world) => {
    world.saving = async () => {
      world.api.set(LIVE, { draft: false, version: 2, html: '<p>Theirs</p>' })
      return 'outside'
    }
    world.start(restore())
  } },
}

async function opStandingDownAt(op: Op, at: number) {
  const { world, pipeline } = ready({ servers: ['a', 'b'], ...(op.draft && { draft: DRAFT }) })
  world.standDownAt(at)
  op.run(world, pipeline)
  await world.advance(40_000)
  const stood = world.stoodDown()
  return stood && { at, ...stood }
}

const loads: Record<string, FakeApiOptions> = {
  'a text with no row yet': {},
  'a text whose row an earlier owner wrote': { state: rowFor(['Start']) },
  'a text with a draft': { draft: { iri: `${SITE_LIVE}-draft-1`, html: '<p>Start draft</p>', version: 1 } },
}

const byOwner = (call: Call) => !!call.request.headers?.['x-cwa-client-id']

async function loadLapsingAt(options: FakeApiOptions, at: number) {
  const site = await createOwnerSite(options)
  let asked = 0
  let lapsed: number | undefined
  let kept: Promise<unknown[]> | undefined
  const keys = () => Promise.all([GEN, COMPACT].map(key => site.redis.client('test:other').get(key)))
  site.fault((call) => {
    const owner = site.owner('a')
    if (lapsed !== undefined || !byOwner(call) || owner?.state !== 'owning' || owner.room() || ++asked !== at) {
      return false
    }
    site.clock.pause('a')
    lapsed = site.calls.length
    kept = keys()
    return true
  }, { delay: ACTING_MS + 1000 })
  await site.open('a', 'alice')
  await site.advance(ACTING_MS + 2000)
  if (lapsed === undefined) {
    return undefined
  }
  const after = site.calls.slice(lapsed).filter(call => byOwner(call) && call.request.method !== 'GET').map(({ request, url }) => `${request.method} ${url}`)
  const redis = JSON.stringify(await kept) === JSON.stringify(await keys())
  await site.clock.resume('a')
  await site.advance(LEASE_MS)
  const bob = await site.open('b', 'bob')
  await site.advance(5000)
  return { at, after, redis, loaded: bob.html() === (site.api.draft ?? site.api.live).html }
}

describe('an owner standing down at any await', () => {
  const unhandled: unknown[] = []
  const heard = (reason: unknown) => unhandled.push(reason)
  beforeEach(() => {
    unhandled.length = 0
    process.on('unhandledRejection', heard)
  })
  afterEach(async () => {
    await new Promise(resolve => setTimeout(resolve, 10))
    process.off('unhandledRejection', heard)
    expect(unhandled).toEqual([])
  })

  test.each(Object.entries(saves))('of %s sends nothing more, changes no room and reports nothing', async (_name, save) => {
    const wrong: unknown[] = []
    let at = 1
    for (; at < 60; at++) {
      const stood = await standingDownAt(save, at)
      if (!stood) {
        break
      }
      const clean = stood.outcome === 'stopped' && stood.sent === 0 && stood.room && !stood.reports.length && stood.retargets === 0
      clean || wrong.push(stood)
    }

    expect([at > 1, wrong]).toEqual([true, []])
  })

  test.each(Object.entries(ops))('of %s sends nothing more, changes no room and reports nothing', async (_name, op) => {
    const wrong: unknown[] = []
    let at = 1
    for (; at < 60; at++) {
      const stood = await opStandingDownAt(op, at)
      if (!stood) {
        break
      }
      const clean = !stood.after.length && stood.room && stood.target && stood.saved
      clean || wrong.push(stood)
    }

    expect([at > 1, wrong]).toEqual([true, []])
  })

  test.each(Object.entries(loads))('of a load of %s writes nothing after the next owner takes it', async (_name, options) => {
    const wrong: unknown[] = []
    let at = 1
    for (; at < 30; at++) {
      const stood = await loadLapsingAt(options, at)
      if (!stood) {
        break
      }
      const clean = stood.after.length === 0 && stood.redis && stood.loaded
      clean || wrong.push(stood)
    }

    expect([at > 1, wrong]).toEqual([true, []])
  })

  test('of a load while its room opens takes no room and closes the one it opened, as a stand-down and no failure', async () => {
    const logged: string[] = []
    const site = await createOwnerSite({ state: rowFor(['Start']), hooks: () => ({ log: event => logged.push(event) }) })
    site.opening = async (server) => {
      if (server === 'a') {
        site.clock.pause('a')
        await new Promise(resolve => site.clock.after(ACTING_MS + 1000, () => resolve(undefined)))
      }
    }
    await site.open('a', 'alice')
    await site.advance(ACTING_MS + 2000)

    const { opened, disconnected } = site.server('a').rooms.direct

    expect([site.owner('a')?.room(), opened.length, disconnected, logged.includes('load failed')]).toEqual([undefined, 1, opened, false])
  })
})
