import { describe, expect, test } from 'vitest'
import { nameFor, noticeOf } from './notice'
import type { NoticeKind } from './notice'
import { LIVE, restore } from '../../../../test/utils/ops-core'
import { ready } from '../../../../test/utils/ops-run'

const entry = (username: string | null, agent?: string) => ({ user: username === null ? null : { username }, agent: agent ? { name: agent } : null })

describe('notice', () => {
  test('the notices read "Published by X", "Deleted by X", "Restored by X", "X kept their version", "Changed outside the editor (by X)"', () => {
    expect((['publish', 'delete', 'restore', 'keep', 'outside'] as NoticeKind[]).map(kind => noticeOf(kind, 'Ann'))).toEqual(['Published by Ann', 'Deleted by Ann', 'Restored by Ann', 'Ann kept their version', 'Changed outside the editor (by Ann)'])
  })

  test('the name is the newest change-history entry\'s, a person\'s or an agent\'s, asked of the published IRI in the background', async () => {
    const { world } = ready()
    const asked: unknown[] = []
    world.core.request = async (build, iri) => {
      asked.push([build, iri])
      return { status: 200, body: { entries: [entry(null, 'Assistant'), entry('Ann')] } }
    }

    expect([await nameFor(world.core), asked]).toEqual(['Assistant', [[{ kind: 'history', iri: LIVE, background: true }, LIVE]]])
  })

  test('with no entry, no access or no answer, the notice names nobody', async () => {
    const { world } = ready()
    const answers = [async () => ({ status: 200, body: { entries: [] } }), async () => ({ status: 403 }), async () => Promise.reject(new Error('lost'))]
    const read: (string | undefined)[] = []
    for (const answer of answers) {
      world.core.request = answer
      read.push(noticeOf('restore', await nameFor(world.core)))
    }

    expect(read).toEqual(['Restored', 'Restored', 'Restored'])
  })

  test('the unlock carries the notice for every window, naming no window, so only the op\'s ID tells the tab that started it', async () => {
    const { world, unlocked } = ready()
    world.onGo = (opId, person) => {
      world.api.set(LIVE, { draft: false, version: 2, html: '<p>Earlier</p>' })
      world.done(opId, true, person)
    }
    world.start(restore(), { person: 'ann', conn: 'a-ann-window' })
    await world.advance(2000)

    expect([unlocked()?.opId, unlocked() && Object.values(unlocked()!).includes('a-ann-window'), unlocked()?.notice]).toEqual(['op-1', false, 'Restored by Ann'])
  })

  test('no notice offers Undo', () => {
    const kinds: NoticeKind[] = ['publish', 'delete', 'restore', 'keep', 'outside', 'refuse', 'gone']

    expect(kinds.flatMap(kind => [noticeOf(kind), noticeOf(kind, 'Ann')]).filter(notice => /undo/i.test(notice))).toEqual([])
  })
})
