import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { ownChanges } from '../../co-editing/own-changes'
import { roomName } from '../../co-editing/room-name'
import { snapshotOf } from '../saving/save'
import { decodeStateBlob } from '../text/state-blob'
import { createOwnerSite, LIVE, SITE } from '../../../../test/utils/owner-site'
import type { Call, OwnerSite, Window } from '../../../../test/utils/owner-site'
import type { HeldMessage } from '../../../../test/utils/fake-redis'
import { answersLocks, deleteDraft, DRAFT, heardOn, OP, passing, publish, restore, runOp, startOp, untilGo } from '../../../../test/utils/owner-ops'

const room = (iri: string, epoch: number) => roomName({ site: SITE, iri, field: 'html', epoch })
const wordsOf = (html: string | null | undefined) => (html ?? '').replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean)
const componentWrites = (site: OwnerSite) => site.writes().filter(({ url }) => url.endsWith(LIVE) || url.endsWith(DRAFT))
const seedOfP = ({ url, request }: Call) => request.method === 'PATCH' && url.includes('/_/collaboration_states/') && (request.body as Record<string, unknown>).forVersion !== undefined
const opTo = (server: string) => ({ to, channel }: HeldMessage) => to === `${server}:subscriber` && channel === OP
const unlockOf = (window: Window) => window.inbox.find(({ type }) => type === 'unlock') as Extract<Window['inbox'][number], { type: 'unlock' }> | undefined

async function ready(options: Parameters<typeof createOwnerSite>[0] = {}) {
  const site = await createOwnerSite({ publishable: true, ...options })
  const alice = answersLocks(await site.open('a', 'alice'))
  await site.advance(1000)
  return { site, alice, heard: heardOn(site) }
}

function startHandoff(window: Window, opId = `handoff-${window.id}`) {
  window.send({ type: 'start', opId, op: { kind: 'handoff', room: window.room } })
}

function leavesWhenMoved(window: Window) {
  window.heard = (message) => {
    message.type === 'lock' && window.send({ type: 'locked', opId: message.opId })
    message.type === 'unlock' && message.name && window.close()
  }
  return window
}

function follows(site: OwnerSite, window: Window, typedWhileLocked: string[]) {
  const held: string[] = []
  const to: { window?: Window } = {}
  window.heard = (message) => {
    if (message.type === 'lock') {
      window.send({ type: 'locked', opId: message.opId })
      held.push(...typedWhileLocked.splice(0))
    }
    if (message.type === 'unlock' && message.name) {
      window.close()
      site.open(window.server, window.cookie, { iri: message.name, epoch: message.epoch }).then((moved) => {
        to.window = answersLocks(moved)
        held.splice(0).forEach(word => moved.type(word))
      })
    }
  }
  return { held, to }
}

describe('handoff', () => {
  test('the first save into P, with no draft and not on the live switch, is a handoff', async () => {
    const { site, alice, heard } = await ready()
    alice.type('first')
    await site.advance(3000)

    expect([heard.of('lock').map(({ rooms }) => Object.keys(rooms)), componentWrites(site).map(({ url, request }) => [url.endsWith(LIVE), request.query?.published]), site.api.live.html, site.api.draft?.html]).toEqual([[[alice.room]], [[true, undefined]], '<p>Start</p>', '<p>Start first</p>'])
  })

  test('a handoff that finds nothing new unlocks every window on the same epoch at once, a cut one included, and writes nothing', async () => {
    const { site, alice, heard } = await ready()
    const bob = await site.open('b', 'bob')
    await site.advance(1000)
    startHandoff(alice)
    await site.advance(3000)

    expect([heard.of('cut').flatMap(({ conns }) => conns), [alice, bob].map(window => [unlockOf(window)?.epoch, window.cut]), componentWrites(site), site.api.draft]).toEqual([[bob.id], [[0, false], [0, false]], [], undefined])
  })

  test('typing goes on into P\'s room until the handoff\'s lock', async () => {
    const { site, alice } = await ready()
    const bob = answersLocks(await site.open('b', 'bob'))
    await site.advance(1000)
    site.redis.messages.hold()
    startHandoff(alice)
    await site.settle()
    bob.type('before')
    const beforeTheLock = [bob.inbox.map(({ type }) => type), site.texts.toHtml(site.server('b').rooms.doc(bob.room))]
    site.redis.messages.release()
    await site.advance(3000)

    expect([beforeTheLock, site.api.draft?.html]).toEqual([[[], '<p>Start before</p>'], '<p>Start before</p>'])
  })

  test('the handoff\'s one write to P creates D with D\'s state at forVersion 1', async () => {
    const { site } = await ready()
    await runOp(site, 'a', restore(), () => {
      site.api.live = { html: '<p>Start</p>', version: site.api.live.version + 1 }
    })
    const alice = answersLocks(await site.open('a', 'alice2'))
    await site.advance(1000)
    alice.type('first')
    await site.advance(3000)
    const [write] = componentWrites(site)
    const sent = (write!.request.body as { collaborationStates: { html: Record<string, unknown> } }).collaborationStates.html
    const doc = new Y.Doc()
    Y.applyUpdate(doc, decodeStateBlob(site.api.draftState?.state)!.y)

    expect([componentWrites(site).length, 'version' in sent, site.api.draftState?.forVersion, decodeStateBlob(site.api.draftState?.state)?.epoch, site.texts.toHtml(doc), write!.request.headers['if-match'], site.storedState()?.epoch]).toEqual([1, false, 1, 0, '<p>Start first</p>', '"2"', 2])
  })

  test('the write\'s answer names D, and the unlock names D', async () => {
    const { site, alice, heard } = await ready()
    alice.type('first')
    await site.advance(3000)

    expect([(componentWrites(site)[0]!.response?.body as { '@id': string })['@id'], heard.of('unlock').map(({ name }) => name)]).toEqual([DRAFT, [DRAFT]])
  })

  test('after a handoff, P\'s windows move to `D@0`, with the handoff write as base', async () => {
    const { site, alice } = await ready()
    const bob = answersLocks(await site.open('b', 'bob'))
    await site.advance(1000)
    alice.type('first')
    await site.advance(3000)
    const written = decodeStateBlob(site.api.draftState?.state)!.y

    expect([alice, bob].map((window) => {
      const unlock = unlockOf(window)
      return [unlock?.epoch, unlock?.name, !!unlock && Y.equalSnapshots(Y.decodeSnapshot(unlock.base), snapshotOf(written))]
    })).toEqual([[0, DRAFT, true], [0, DRAFT, true]])
  })

  test('a fully saved window shows no conflict message after a handoff', async () => {
    const { site, alice } = await ready()
    const own = ownChanges(alice.doc, () => false)
    alice.type('first')
    await site.advance(3000)
    const unlock = unlockOf(alice)!

    expect(own.pastBase(unlock.base, unlock.prior)).toBe(false)
  })

  test('every word that reached P before the lock is in D once', async () => {
    const { site, alice } = await ready({ servers: ['a', 'b', 'c'] })
    const bob = answersLocks(await site.open('b', 'bob'))
    const carol = answersLocks(await site.open('c', 'carol'))
    await site.advance(1000)
    alice.type('one')
    bob.type('two')
    carol.type('three')
    alice.type('four')
    await site.advance(3000)
    const words = wordsOf(site.api.draft?.html)

    expect([['one', 'two', 'three', 'four'].map(word => words.filter(one => one === word).length), wordsOf(site.api.live.html)]).toEqual([[1, 1, 1, 1], ['Start']])
  })

  test('keys typed during the handoff are held and land in D', async () => {
    const { site, alice } = await ready()
    const { to } = follows(site, alice, ['held'])
    alice.type('first')
    await site.advance(5000)

    expect([to.window?.room, wordsOf(site.api.draft?.html), wordsOf(site.api.live.html)]).toEqual([room(DRAFT, 0), ['Start', 'first', 'held'], ['Start']])
  })

  test('a handoff that crashes after its write leaves D with that write\'s state', async () => {
    const { site } = await ready({ servers: ['a', 'b'] })
    const bob = answersLocks(await site.open('b', 'bob'))
    await site.advance(1000)
    const owner = (await site.lease())!.split(':')[0]!
    const other = owner === 'a' ? 'b' : 'a'
    site.fault(({ url, request }) => request.method === 'PATCH' && url.endsWith(LIVE), () => {
      site.crash(owner)
      return undefined
    })
    bob.type('first')
    await site.advance(1000)
    const written = structuredClone(site.api.draftState)
    await site.advance(40_000)

    expect([site.api.draft?.html, site.api.draftState?.state === written?.state || decodeStateBlob(site.api.draftState?.state)?.term !== decodeStateBlob(written?.state)?.term, site.owners(), site.api.live.html]).toEqual(['<p>Start first</p>', true, [other], '<p>Start</p>'])
  })

  test('two first edits at once make one draft holding every word', async () => {
    const { site, alice, heard } = await ready()
    const bob = answersLocks(await site.open('b', 'bob'))
    await site.advance(1000)
    alice.type('one')
    bob.type('two')
    startHandoff(alice)
    startHandoff(bob)
    await site.advance(5000)

    expect([site.api.draft?.iri, wordsOf(site.api.draft?.html).sort(), componentWrites(site).filter(({ url }) => url.endsWith(LIVE)).length, heard.of('lock').length]).toEqual([DRAFT, ['Start', 'one', 'two'], 1, 1])
  })

  test('a flush that started a handoff is answered with D', async () => {
    const { site, alice } = await ready()
    alice.type('first')
    const reported: string[] = []
    site.told.push((conn, message) => conn === alice.id && reported.push(message.type))
    const flushed = await site.owner('a')!.flush()
    const saved = site.owner('a')!.version(DRAFT)

    expect([flushed, saved?.component.html, saved?.room]).toEqual([true, '<p>Start first</p>', room(DRAFT, 0)])
  })

  test('a Publish behind a handoff waits its turn and runs on D', async () => {
    const { site, alice, heard } = await ready()
    alice.type('first')
    startHandoff(alice)
    await site.settle()
    const request = await startOp(site, 'b', publish())
    const answer = await untilGo(site, request)
    site.api.publish()
    request.send({ type: 'done', opId: request.opId, ok: true })
    await site.advance(3000)

    expect([answer, heard.of('lock').map(({ rooms }) => Object.keys(rooms).sort()), site.api.live.html, site.api.draft]).toEqual(['go', [[alice.room], [room(DRAFT, 0), room(LIVE, 1)].sort()], '<p>Start first</p>', undefined])
  })

  test('editing live beside a draft saves into P with no handoff', async () => {
    const site = await createOwnerSite({ publishable: true, draft: { iri: DRAFT, html: '<p>Draft</p>', version: 1 } })
    const heard = heardOn(site)
    const stale = answersLocks(await site.open('a', 'stale'))
    await site.advance(1000)
    stale.type('first')
    await site.advance(3000)
    const pat = answersLocks(await site.open('a', 'pat'))
    await site.advance(1000)
    pat.type('live')
    await site.advance(3000)

    expect([heard.of('lock').length, unlockOf(stale)?.name, pat.room, site.api.live.html, site.api.draft?.html, componentWrites(site).map(({ request }) => request.query?.published)]).toEqual([1, DRAFT, room(LIVE, 1), '<p>Start live</p>', '<p>Draft</p>', [undefined, 'true']])
  })

  async function besideDraft(servers = ['a', 'b']) {
    const site = await createOwnerSite({ publishable: true, servers, draft: { iri: DRAFT, html: '<p>Draft</p>', version: 1 } })
    const stale = answersLocks(await site.open('a', 'stale'))
    await site.advance(1000)
    stale.type('first')
    await site.advance(3000)
    const pat = answersLocks(await site.open('b', 'pat'))
    await site.advance(1000)
    return { site, pat }
  }

  function keepMine(site: OwnerSite, window: Window, html: string) {
    const mine = new Y.Doc()
    site.texts.replace(mine, html)
    window.send({ type: 'start', opId: 'keep-1', op: { kind: 'keep', room: window.room, update: Y.encodeStateAsUpdate(mine) } })
  }

  const keepAnswers = (window: Window) => window.inbox.filter(({ type }) => type === 'fail' || type === 'moved' || type === 'unlock' || type === 'lock')

  test('a Keep mine for the live version beside a draft never writes into it: the window is moved to the draft and chooses again there', async () => {
    const { site, pat } = await besideDraft()
    const from = site.writes().length
    keepMine(site, pat, '<p>Mine</p>')
    await site.advance(3000)
    const draft = decodeStateBlob(site.api.draftState?.state)

    expect([site.writes().slice(from), site.api.live.html, keepAnswers(pat)]).toEqual([[], '<p>Start</p>', [{ type: 'fail', opId: 'keep-1', reason: 'moved' }, { type: 'moved', epoch: draft?.epoch, name: DRAFT }]])
  })

  test('after a crash, the new owner still sends a Keep mine for the live version beside a draft to the draft, writing nothing', async () => {
    const { site, pat } = await besideDraft()
    await site.crash('a')
    await site.advance(30_000)
    const from = site.writes().length
    keepMine(site, pat, '<p>Mine</p>')
    await site.advance(3000)
    const draft = decodeStateBlob(site.api.draftState?.state)

    expect([site.owners(), site.writes().slice(from).filter(({ url }) => url.endsWith(LIVE)), site.api.live.html, keepAnswers(pat).slice(-2)]).toEqual([['b'], [], '<p>Start</p>', [{ type: 'fail', opId: 'keep-1', reason: 'moved' }, { type: 'moved', epoch: draft?.epoch, name: DRAFT }]])
  })

  test('typing that ran into a failed handoff is handed off again', async () => {
    const { site, alice } = await ready()
    site.fault(({ url, request }) => request.method === 'PATCH' && url.endsWith(LIVE), 500)
    alice.type('first')
    await site.advance(10_000)

    expect([site.api.draft?.html, site.api.live.html]).toEqual(['<p>Start first</p>', '<p>Start</p>'])
  })

  test('a handoff whose answer is lost is settled as ours when D holds what it sent', async () => {
    const { site, alice } = await ready()
    site.fault(({ url, request }) => request.method === 'PATCH' && url.endsWith(LIVE), 'lost')
    alice.type('first')
    await site.advance(30_000)

    expect([site.api.draft?.iri, site.api.draft?.html, componentWrites(site).length, unlockOf(alice)?.name]).toEqual([DRAFT, '<p>Start first</p>', 1, DRAFT])
  })

  test('after a handoff, a window that joins P edits P beside D, never told P has ended', async () => {
    const { site, alice } = await ready()
    alice.type('first')
    await site.advance(3000)
    const pat = await site.open('a', 'pat')
    await site.advance(1000)

    expect([pat.room, pat.inbox, site.server('a').owning.relay.holds(pat.id)]).toEqual([room(LIVE, 1), [], true])
  })

  test('a live version whose seed keeps failing after its handoff moves its windows and tries again no faster than every 2 s', async () => {
    const { site, alice, heard } = await ready()
    site.fault(({ url, request }) => request.method === 'PATCH' && url.includes('/_/collaboration_states/') && (request.body as Record<string, unknown>).forVersion !== undefined, 500, 100)
    alice.type('first')
    await site.advance(10_000)

    expect([unlockOf(alice)?.name, site.api.draft?.html, heard.of('lock').length <= 6]).toEqual([DRAFT, '<p>Start first</p>', true])
  })

  test('a window that comes back to P\'s room from before a handoff, on any server, is moved on at once, so the handed-off words in that room never come back', async () => {
    const { site, alice } = await ready()
    const bob = answersLocks(await site.open('b', 'bob'))
    await site.advance(1000)
    alice.type('first')
    await site.advance(3000)
    const [onA, onB] = [await site.open('a', 'carol', { epoch: 0 }), await site.open('b', 'dan', { epoch: 0 })]
    await site.advance(500)

    expect([unlockOf(bob)?.name, await onA.joined, await onB.joined]).toEqual([DRAFT, { moved: 1 }, { moved: 1 }])
  })

  test('a room a handoff cut is spent: when P\'s seed cannot be written and D is then deleted, the retry makes no new draft and P holds its stored text', async () => {
    const { site, alice } = await ready()
    leavesWhenMoved(alice)
    site.fault(({ url, request }) => request.method === 'PATCH' && url.includes('/_/collaboration_states/') && (request.body as Record<string, unknown>).forVersion !== undefined, 500, 100)
    alice.type('first')
    await site.advance(3000)
    const handedOff = componentWrites(site).length
    await runOp(site, 'a', deleteDraft(), () => site.api.discard())
    await site.advance(10_000)
    const live = site.owner('a')!.version(LIVE)!

    expect([handedOff, componentWrites(site).length, site.api.draft, site.texts.toHtml(live.doc), site.api.live.html]).toEqual([1, 1, undefined, '<p>Start</p>', '<p>Start</p>'])
  })

  test('two handoffs at once whose seed of P cannot be written put both windows\' words in D once, and leave P\'s room with its stored text', async () => {
    const { site, alice } = await ready()
    const bob = await site.open('b', 'bob')
    ;[alice, bob].forEach(leavesWhenMoved)
    await site.advance(1000)
    site.fault(({ url, request }) => request.method === 'PATCH' && url.includes('/_/collaboration_states/') && (request.body as Record<string, unknown>).forVersion !== undefined, 500, 100)
    site.redis.messages.hold()
    alice.type('first')
    bob.type('second')
    startHandoff(alice)
    startHandoff(bob)
    site.redis.messages.release()
    await site.advance(15_000)

    expect([wordsOf(site.api.draft?.html).filter(word => word === 'first' || word === 'second').sort(), [alice, bob].map(window => unlockOf(window)?.name), ['a', 'b'].map(at => site.texts.toHtml(site.server(at).rooms.doc(alice.room)))]).toEqual([['first', 'second'], [DRAFT, DRAFT], ['<p>Start</p>', '<p>Start</p>']])
  })

  test('P\'s room after a handoff never holds the handed-off words', async () => {
    const { site, alice } = await ready()
    alice.type('first')
    await site.advance(3000)
    const live = site.owner('a')!.version(LIVE)!

    expect([live.room, site.texts.toHtml(live.doc), live.published]).toEqual([room(LIVE, 1), '<p>Start</p>', true])
  })

  describe('a room a handoff made a draft from and could not move on', () => {
    test('is set back only once its windows have left, so a window whose unlock is held still holds its words, and its late ones go past the base', async () => {
      const { site, alice } = await ready()
      leavesWhenMoved(alice)
      const bob = await site.open('b', 'bob')
      const own = ownChanges(bob.doc, () => false)
      await site.advance(1000)
      site.fault(seedOfP, 500, 100)
      bob.type('second')
      await site.advance(1000)
      site.redis.messages.hold()
      alice.type('first')
      await passing(site, 2500, opTo('b'))
      bob.type('late')
      await passing(site, 8000, opTo('b'))
      site.redis.messages.release()
      await site.settle()
      const unlock = unlockOf(bob)!
      const shown = wordsOf(bob.html())
      const carried = own.pastBase(unlock.base, unlock.prior)
      bob.close()
      await site.advance(1000)

      expect([unlock.name, ['second', 'late'].map(word => shown.includes(word)), carried, wordsOf(site.api.draft?.html).includes('late'), site.texts.toHtml(site.server('a').rooms.doc(alice.room))]).toEqual([DRAFT, [true, true], true, false, '<p>Start</p>'])
    })

    test('is set back 20 s after its unlock even when a window it moved never leaves', async () => {
      const { site, alice } = await ready()
      site.fault(seedOfP, 500, 100)
      alice.type('first')
      await site.advance(5000)
      const before = alice.html()
      await site.advance(20_000)

      expect([unlockOf(alice)?.name, before, alice.html()]).toEqual([DRAFT, '<p>Start first</p>', '<p>Start</p>'])
    })

    test('a join while it waits for its reset is held, told the lock, and opens on the reset text', async () => {
      const { site, alice } = await ready()
      site.fault(seedOfP, 500, 100)
      answersLocks(await site.open('b', 'bob'))
      await site.advance(1000)
      alice.type('first')
      await site.advance(5000)
      const carol = await site.open('b', 'carol', { epoch: 0 })
      let opened = false
      carol.joined.then(() => opened = true)
      await site.advance(5000)
      const waiting = [opened, carol.inbox.map(({ type }) => type)]
      await site.advance(15_000)

      expect([waiting, opened, carol.html()]).toEqual([[false, ['lock']], true, '<p>Start</p>'])
    })

    test('a window that joins while it waits for its reset, on a server that never heard its lock, is told the lock, and its keys go in after the reset and are kept', async () => {
      const { site, alice } = await ready()
      site.fault(seedOfP, 500, 100)
      alice.type('first')
      await site.advance(5000)
      const carol = await site.open('b', 'carol', { epoch: 0 })
      const own = ownChanges(carol.doc, () => false)
      const told = (type: string) => carol.inbox.some(message => message.type === type)
      await site.advance(1000)
      const locked = told('lock')
      locked || carol.type('kept')
      for (let waited = 0; waited < 25_000 && locked && !told('unlock'); waited += 100) {
        await site.advance(100)
      }
      locked && carol.type('kept')
      await site.advance(10_000)
      const last = carol.inbox.filter(message => message.type === 'unlock').at(-1) as Extract<Window['inbox'][number], { type: 'unlock' }>
      const stored = [wordsOf(site.api.draft?.html), wordsOf(site.api.live.html)].some(words => words.includes('kept'))

      expect([locked, stored || (!!last.name && own.pastBase(last.base, last.prior) && wordsOf(carol.html()).includes('kept'))]).toEqual([true, true])
    })

    test('a later op on it starts from its stored text while a window is still on it, and never hands the words on again', async () => {
      const { site, alice } = await ready()
      site.fault(seedOfP, 500, 100)
      alice.type('first')
      await site.advance(5000)
      await runOp(site, 'a', restore())
      await site.advance(1000)

      expect([unlockOf(alice)?.name, componentWrites(site).length, site.texts.toHtml(site.owner('a')!.version(LIVE)!.doc), site.api.live.html, wordsOf(site.api.draft?.html).includes('first')]).toEqual([DRAFT, 1, '<p>Start</p>', '<p>Start</p>', true])
    })

    test('is set back to P as read after the draft was made, not as it was cut', async () => {
      const { site, alice } = await ready()
      leavesWhenMoved(alice)
      site.fault(seedOfP, 500, 100)
      site.fault(({ url, request }) => request.method === 'GET' && url.endsWith(LIVE) && !!site.api.draft, () => {
        site.api.live = { html: '<p>Changed</p>', version: site.api.live.version + 1 }
        return undefined
      })
      alice.type('first')
      await site.advance(10_000)

      expect([unlockOf(alice)?.name, site.texts.toHtml(site.server('a').rooms.doc(alice.room))]).toEqual([DRAFT, '<p>Changed</p>'])
    })

    test.each([
      ['D cannot be read once made', (_site: OwnerSite) => ({ url, request }: Call) => request.method === 'GET' && url.endsWith(DRAFT)],
      ['P cannot be read once D is made', (site: OwnerSite) => ({ url, request }: Call) => request.method === 'GET' && url.endsWith(LIVE) && !!site.api.draft],
    ])('when %s, its windows stay and it is set back to its stored text at once, the words staying in D', async (_, when) => {
      const { site, alice } = await ready()
      site.fault(when(site), 500, 100)
      alice.type('first')
      await site.advance(10_000)

      expect([unlockOf(alice)?.name, alice.html(), site.texts.toHtml(site.owner('a')!.version(LIVE)!.doc), wordsOf(site.api.draft?.html).includes('first'), componentWrites(site).length]).toEqual([undefined, '<p>Start</p>', '<p>Start</p>', true, 1])
    })

    test.each([
      ['a 412', 412],
      ['a 503', 503],
      ['a 412 then 503s until the tries run out', 'mixed'],
    ] as const)('when P\'s seed fails with %s, every room and window agrees and every word is in D or carried', async (_, fault) => {
      const { site, alice } = await ready()
      const bob = await site.open('b', 'bob')
      const own = new Map([alice, bob].map(window => [window, ownChanges(window.doc, () => false)]))
      const moved = [alice, bob].map(window => follows(site, window, []))
      await site.advance(1000)
      let tries = 0
      site.fault(seedOfP, fault === 'mixed' ? () => ({ status: tries++ ? 503 : 412, headers: {}, body: { detail: 'fault' } }) : fault, 100)
      bob.type('second')
      await site.advance(1000)
      site.redis.messages.hold()
      alice.type('first')
      await passing(site, 2500, opTo('b'))
      bob.type('late')
      await passing(site, 8000, opTo('b'))
      site.redis.messages.release()
      await site.advance(5000)
      const carried = [alice, bob].flatMap((window) => {
        const unlock = unlockOf(window)!
        return own.get(window)!.pastBase(unlock.base, unlock.prior) ? wordsOf(window.html()) : []
      })
      const windows = moved.map(({ to }) => to.window!)
      const rooms = [alice.room, windows[0]!.room].map(name => ['a', 'b'].map(at => site.texts.toHtml(site.server(at).rooms.doc(name))))
      const draft = wordsOf(site.api.draft?.html)

      expect([rooms.map(([onA, onB]) => onA === onB), rooms[0]![0], windows.map(window => window.html() === rooms[1]![0]), ['first', 'second', 'late'].filter(word => !draft.includes(word) && !carried.includes(word))]).toEqual([[true, true], '<p>Start</p>', [true, true], []])
    })
  })
})
