import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { afterOp } from '../../co-editing/after-op'
import { ownChanges } from '../../co-editing/own-changes'
import type { Messages } from '../../co-editing/protocol'
import { createOwnerSite } from '../../../../test/utils/owner-site'
import type { OwnerSite, Window } from '../../../../test/utils/owner-site'
import { answersLocks, heardOn, restore, runOp, startOp, untilGo } from '../../../../test/utils/owner-ops'

type Unlock = Extract<Messages['toWindow'], { type: 'unlock' }>

function asTheBrowser(window: Window) {
  const own = ownChanges(window.doc, () => false)
  let copy: Y.Doc | undefined
  const shown: (string | undefined)[] = []
  window.heard = (message) => {
    if (message.type === 'lock') {
      copy = new Y.Doc({ gc: false })
      Y.applyUpdate(copy, Y.encodeStateAsUpdate(window.doc))
      queueMicrotask(() => window.send({ type: 'locked', opId: message.opId, sv: Y.encodeStateVector(window.doc), seen: Y.encodeSnapshot(Y.snapshot(window.doc)) }))
    }
    if (message.type === 'unlock' && copy) {
      const unlock = message as Unlock
      const conflict = afterOp({ copy, own, changed: unlock.changed, sv: unlock.sv, edit: unlock.edit, base: unlock.base, prior: unlock.prior, ports: { held: (words: Y.Doc) => ({ text: 'held', words }), unlockInput: () => {}, clearUndo: () => {} } as never, ...(unlock.notice && { notice: unlock.notice }) })
      shown.push(conflict?.conflict.text)
    }
  }
  return shown
}

async function opened(site: OwnerSite) {
  const window = await site.open('b', 'bob')
  await site.advance(1000)
  return { window, shown: asTheBrowser(window) }
}

describe('what a window shows at an unlock, from the owner\'s base and prior', () => {
  test('22: a window whose words were all saved shows nothing after a restore that took them out', async () => {
    const site = await createOwnerSite()
    const { window, shown } = await opened(site)
    window.type('saved')
    await site.advance(3000)
    await runOp(site, 'a', restore(), () => {
      site.api.live = { html: '<p>Start</p>', version: site.api.live.version + 1 }
    })
    await site.advance(3000)

    expect([shown, window.html()]).toEqual([[undefined], '<p>Start</p>'])
  })

  test('22: a window whose typing the cut saved shows nothing after a restore', async () => {
    const site = await createOwnerSite()
    const { window, shown } = await opened(site)
    window.type('cut')
    await runOp(site, 'a', restore(), () => {
      site.api.live = { html: '<p>Start</p>', version: site.api.live.version + 1 }
    })
    await site.advance(3000)

    expect([shown, window.html()]).toEqual([[undefined], '<p>Start</p>'])
  })

  test('20: a window whose unsaved words an outside write removed shows the conflict message', async () => {
    const site = await createOwnerSite()
    const { window, shown } = await opened(site)
    site.fault(call => call.request.method === 'PATCH' && !call.url.includes('collaboration_states'), 503)
    window.type('unsaved')
    await site.advance(1000)
    site.api.live = { html: '<p>Outside</p>', version: site.api.live.version + 1 }
    window.send({ type: 'refresh' })
    await site.advance(5000)

    expect([shown, site.stored(), window.html()]).toEqual([['held'], '<p>Outside</p>', '<p>Outside</p>'])
  })

  test('M4: a window joining a server that held no window when the lock went out is locked from its join until the unlock', async () => {
    const site = await createOwnerSite()
    await site.open('a', 'alice')
    await site.advance(1000)
    const request = await startOp(site, 'a', restore())
    await untilGo(site, request)
    const bob = answersLocks(await site.open('b', 'bob'))
    site.api.live = { html: '<p>Start</p>', version: site.api.live.version + 1 }
    request.send({ type: 'done', opId: request.opId, ok: true })
    await site.advance(3000)

    expect([bob.inbox.map(({ type }) => type), bob.html()]).toEqual([['lock', 'unlock'], '<p>Start</p>'])
  })

  test('an op\'s lock sent after the clock stepped back still has an until above the last lock of the term, so no relay takes it for a stale one', async () => {
    const site = await createOwnerSite()
    answersLocks(await site.open('a', 'alice'))
    await site.advance(1000)
    const heard = heardOn(site)
    await runOp(site, 'a', restore(), () => {}, { opId: 'op-1' })
    const last = heard.of('lock').at(-1)!.until
    site.redis.time.advance(-2000)
    await runOp(site, 'a', restore(), () => {}, { opId: 'op-2' })

    expect(heard.of('lock').filter(({ opId }) => opId === 'op-2').map(({ until }) => until - last)).toEqual([1])
  })

  test('M4: a window joining a server after an op unlocked is not locked by it', async () => {
    const site = await createOwnerSite()
    await site.open('a', 'alice')
    await site.advance(1000)
    await runOp(site, 'a', restore(), () => {
      site.api.live = { html: '<p>Start</p>', version: site.api.live.version + 1 }
    })
    const bob = answersLocks(await site.open('b', 'bob'))
    await site.advance(3000)

    expect([bob.inbox.map(({ type }) => type), bob.html()]).toEqual([[], '<p>Start</p>'])
  })
})
