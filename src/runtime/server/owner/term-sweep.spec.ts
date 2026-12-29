import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { createSavingWorld, isWrite, texts } from '../../../../test/utils/saving-world'
import type { SavingWorld } from '../../../../test/utils/saving-world'
import type { SaveInput, SaveOutcome } from './core'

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
})
