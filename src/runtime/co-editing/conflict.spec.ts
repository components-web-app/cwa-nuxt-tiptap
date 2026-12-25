import { afterEach, describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { ownChanges } from './own-changes'
import { conflictMessage } from './connection'
import { B, D, H, P, peer, saveOf, seed, sync } from '../../../test/utils/y-peers'
import type { Peer } from '../../../test/utils/y-peers'
import { fakeRelay as relay, textOf } from '../../../test/utils/fake-relay'
import { connected, DRAFT, DRAFT_TEXT, deleteIn, room, siteRoom, typeInto } from '../../../test/utils/connected-window'

vi.mock('@hocuspocus/provider', async () => (await import('../../../test/utils/fake-relay')).fakeRelay.hocuspocus)
vi.mock('./socket', async importOriginal => (await import('../../../test/utils/fake-relay')).fakeRelay.tabbed(await importOriginal<typeof import('./socket')>()))

afterEach(() => {
  relay.reset()
  vi.useRealTimers()
})

const fromRoom = (origin: unknown) => origin === 'sync'

function owner(clientID = 1) {
  const room = peer(clientID)
  room.set(D(P('alpha beta')), 'owner')
  return room
}

function windowOn(room: Peer, clientID: number) {
  const window = peer(clientID, Y.encodeStateAsUpdate(room.doc))
  return { window, own: ownChanges(window.doc, fromRoom) }
}

function takeOverClientId(window: Peer) {
  const before = window.doc.clientID
  const other = peer(0, Y.encodeStateAsUpdate(window.doc))
  other.doc.clientID = before
  other.set(D(P(`${window.text()} x`)), 'typing')
  Y.applyUpdate(window.doc, Y.encodeStateAsUpdate(other.doc, Y.encodeStateVector(window.doc)), 'sync')
  return before
}

describe('the base rule: a window moving rooms shows the conflict message only for its own changes the room\'s base lacks', () => {
  test('a window moving rooms with nothing past the base just switches', () => {
    const room = owner()
    const { own } = windowOn(room, 11)

    expect(own.pastBase(saveOf(room.doc))).toBe(false)
  })

  test('own inserts past the base show the conflict message', () => {
    const room = owner()
    const base = saveOf(room.doc)
    const { window, own } = windowOn(room, 11)

    window.set(D(P('alpha beta LATE')))

    expect(own.pastBase(base)).toBe(true)
  })

  test('a delete-only edit not in the base shows it', () => {
    const room = owner()
    const { window, own } = windowOn(room, 14)
    const base = saveOf(room.doc)

    window.set(D(P('alpha')))
    const next = seed(Y.encodeStateAsUpdate(room.doc), D(P('alpha beta gamma')))

    expect([own.pastBase(base), next.text()]).toEqual([true, 'alpha beta gamma'])
  })

  test('formatting alone, not in the base, shows it', () => {
    const room = owner()
    const { window, own } = windowOn(room, 15)
    const base = saveOf(room.doc)

    window.set(D(P('alpha ', B('beta'))))

    expect(own.pastBase(base)).toBe(true)
  })

  test.each([['and typing goes on under the new one', true], ['with nothing typed since', false]])('typing under a clientID that Yjs replaced shows it, %s', (_, after) => {
    const room = owner(2)
    const { window, own } = windowOn(room, 13)
    const base = saveOf(room.doc)
    window.set(D(P('alpha beta LOST')))

    const before = takeOverClientId(window)
    after && window.set(D(P(`${window.text()} MORE`)))

    expect([window.doc.clientID !== before, own.pastBase(base)]).toEqual([true, true])
  })

  test('unsaved typing in the cut, then an outside write over it, shows it', () => {
    const room = owner()
    const lastSave = saveOf(room.doc)
    const { window, own } = windowOn(room, 12)
    window.set(D(P('alpha beta UNSAVED')))
    sync(window, room)

    const next = seed(Y.encodeStateAsUpdate(room.doc), D(P('outside text')))

    expect([next.text(), own.pastBase(lastSave)]).toEqual(['outside text', true])
  })

  test('typing that reached the owner before the cut, so the cut save holds it, shows nothing', () => {
    const room = owner()
    const { window, own } = windowOn(room, 17)
    window.set(D(P('alpha beta IN')))
    sync(window, room)

    expect(own.pastBase(saveOf(room.doc))).toBe(false)
  })

  test('typing that arrived after the cut shows it', () => {
    const room = owner()
    const { window, own } = windowOn(room, 11)
    window.set(D(P('alpha beta IN')))
    sync(window, room)
    const cutSave = saveOf(room.doc)

    window.set(D(P('alpha beta IN LATE')))

    expect(own.pastBase(cutSave)).toBe(true)
  })

  test('a fully saved live window shows nothing after a publish, whose base for it is the live version\'s own cut save', () => {
    const live = owner(3)
    const { window, own } = windowOn(live, 16)
    window.set(D(P('alpha beta saved')))
    sync(window, live)
    const draft = owner(1)
    const liveCutSave = saveOf(live.doc)

    const published = seed(Y.encodeStateAsUpdate(draft.doc), D(P('alpha beta')))

    expect([published.text(), own.pastBase(liveCutSave)]).toEqual(['alpha beta', false])
  })

  test('another window\'s unsaved words never make this one show it', () => {
    const room = owner()
    const { window, own } = windowOn(room, 11)
    const { window: other } = windowOn(room, 21)
    const base = saveOf(room.doc)

    other.set(D(P('alpha beta THEIRS')))
    sync(other, room)
    sync(room, window)
    other.set(D(P('alpha')))
    sync(other, window)

    expect([window.text(), own.pastBase(base)]).toEqual(['alpha', false])
  })

  test('an Enter and a heading change by this window, not in the base, show it', () => {
    const room = owner()
    const { window, own } = windowOn(room, 11)
    const base = saveOf(room.doc)

    window.set(D(H('alpha'), P('beta')))

    expect(own.pastBase(base)).toBe(true)
  })

  test('own unsaved words hidden under a paragraph the new base deletes show it', () => {
    const room = owner()
    const prior = saveOf(room.doc)
    const { window: refused } = windowOn(room, 31)
    refused.set(D(P('alpha beta'), P('new')))
    sync(refused, room)
    const { window, own } = windowOn(room, 11)
    window.set(D(P('alpha beta'), P('new inside')))
    sync(window, room)
    room.doc.transact(() => room.doc.getXmlFragment('default').delete(1, 1), 'undo')

    expect([own.pastBase(saveOf(room.doc)), own.pastBase(saveOf(room.doc), prior)]).toEqual([false, true])
  })

  test('own words deleted in the new base show it only when they were past the previous base', () => {
    const room = owner()
    const { window, own } = windowOn(room, 11)
    window.set(D(P('alpha beta mine')))
    sync(window, room)
    const savedWithMine = saveOf(room.doc)
    room.set(D(P('alpha beta')), 'keep')

    expect([own.pastBase(saveOf(room.doc), savedWithMine), own.pastBase(saveOf(room.doc), Y.encodeSnapshot(Y.emptySnapshot))]).toEqual([false, true])
  })

  test('own words typed and erased before the op never show it', () => {
    const room = owner()
    const { window, own } = windowOn(room, 11)
    window.set(D(P('alpha beta gone')))
    window.set(D(P('alpha beta')))
    sync(window, room)

    expect(own.pastBase(saveOf(room.doc), Y.encodeSnapshot(Y.emptySnapshot))).toBe(false)
  })

  test('own words an op removes from the cut, alive in the base, never show it', () => {
    const room = owner()
    const prior = saveOf(room.doc)
    const { window, own } = windowOn(room, 11)
    window.set(D(P('alpha beta cut')))
    sync(window, room)
    const cutSave = saveOf(room.doc)
    seed(Y.encodeStateAsUpdate(room.doc), D(P('restored')))

    expect(own.pastBase(cutSave, prior)).toBe(false)
  })

  test('a base that cannot be read counts every own change as missing, and none as nothing', () => {
    const room = owner()
    const { window, own } = windowOn(room, 11)
    const before = own.pastBase(new Uint8Array([255]))

    window.set(D(P('alpha beta x')))

    expect([before, own.pastBase(new Uint8Array([255]))]).toEqual([false, true])
  })

  test('once stopped, it records nothing more', () => {
    const room = owner()
    const { window, own } = windowOn(room, 11)
    const base = saveOf(room.doc)

    own.stop()
    window.set(D(P('alpha beta x')))

    expect(own.pastBase(base)).toBe(false)
  })
})

async function lockedWindow() {
  vi.useFakeTimers()
  relay.seeds[room(0)] = '<p>Hello</p>'
  const window = await connected()
  return window
}

async function restoredOver(window: Awaited<ReturnType<typeof lockedWindow>>, words = 'mine ', notice = 'Restored by Ann') {
  const lastSave = relay.save(room(0))
  window.type(words)
  await window.settle()
  relay.lock(room(0), 'op-1')
  await window.settle()
  relay.seedRoom(room(1), room(0), '<p>Restored</p>')
  relay.unlock(room(0), { opId: 'op-1', epoch: 1, base: lastSave, notice })
  await window.settle()
}

describe('the conflict message a window shows when it moves rooms with words the base lacks', () => {
  test('the message reads "This text was changed (Restored by X) before your last edits were saved."', () => {
    expect([conflictMessage('Restored by Ann'), conflictMessage()]).toEqual(['This text was changed (Restored by Ann) before your last edits were saved.', 'This text was changed before your last edits were saved.'])
  })

  test('a window whose words the base lacks opens the new room and shows the message with its old text, and one whose base holds them just switches', async () => {
    const window = await lockedWindow()
    await restoredOver(window)
    const shown = window.connection.conflict.value
    const after = [window.connection.shared.value?.epoch, window.text(), shown?.text, shown?.notice, shown?.copyOnly, window.calls.filter(([call]) => call === 'conflict')]
    window.connection.disconnect()
    relay.reset()

    const saved = await lockedWindow()
    saved.type('mine ')
    await saved.settle()
    relay.lock(room(0), 'op-1')
    await saved.settle()
    relay.seedRoom(room(1), room(0), '<p>Restored</p>')
    relay.unlock(room(0), { opId: 'op-1', epoch: 1, base: relay.save(room(0)), notice: 'Restored by Ann' })
    await saved.settle()

    expect([after, [saved.connection.shared.value?.epoch, saved.connection.conflict.value, saved.connection.notice.value]]).toEqual([
      [1, 'Restored', 'mine Hello', 'Restored by Ann', false, [['conflict', 'mine Hello']]],
      [1, undefined, 'Restored by Ann'],
    ])
  })

  test('a window whose unsaved words the new base deletes shows the message', async () => {
    const window = await lockedWindow()
    const prior = relay.save(room(0))
    window.type('mine ')
    await window.settle()
    relay.lock(room(0), 'op-1')
    await window.settle()
    const doc = new Y.Doc({ gc: false })
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(relay.roomDoc(room(0))))
    doc.transact(() => ((doc.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText).delete(0, 5))
    relay.unlock(room(0), { opId: 'op-1', epoch: 1, base: Y.encodeSnapshot(Y.snapshot(doc)), prior })
    await window.settle()

    expect(window.connection.conflict.value?.text).toBe('mine Hello')
  })

  test('a delete-only edit the base lacks shows the message', async () => {
    const window = await lockedWindow()
    const lastSave = relay.save(room(0))
    deleteIn(window.doc(), 0, 1)
    await window.settle()
    relay.lock(room(0), 'op-1')
    await window.settle()
    relay.unlock(room(0), { opId: 'op-1', epoch: 1, base: lastSave })
    await window.settle()

    expect(window.connection.conflict.value?.text).toBe('ello')
  })

  test('a window with the message open sends `locked` at once to a later lock, before its room has even synced', async () => {
    const window = await lockedWindow()
    relay.holdJoins(room(2))
    await restoredOver(window)
    relay.unlock(room(1), { opId: 'op-2', epoch: 2, base: relay.save(room(1)) })
    await window.settle()

    relay.lock(room(2), 'op-3')
    await window.settle()

    expect([window.connection.shared.value?.provider.synced, relay.heard(room(2))]).toEqual([false, [{ type: 'locked', opId: 'op-3' }]])
  })

  test('a later op leaves the open message and its Keep mine target as they were', async () => {
    const window = await lockedWindow()
    await restoredOver(window)
    const shown = window.connection.conflict.value

    relay.lock(room(1), 'op-2')
    await window.settle()
    relay.seedRoom(room(2), room(1), '<p>Published</p>')
    relay.unlock(room(1), { opId: 'op-2', epoch: 2, base: relay.save(room(1)), notice: 'Published by Bo' })
    await window.settle()
    window.connection.keepMine()
    await window.settle()
    const start = relay.heard(room(2)).find(message => message.type === 'start') as { op: { kind: string, room: string, update: Uint8Array } }
    const kept = new Y.Doc()
    Y.applyUpdate(kept, start.op.update)

    expect([window.connection.conflict.value, window.connection.keeping.value?.conflict === shown, start.op.kind, start.op.room, textOf(kept), window.text()]).toEqual([undefined, true, 'keep', siteRoom(2), 'mine Hello', 'Published'])
  })

  test('a refused typist sees the message with Copy only, and Keep mine there sends nothing', async () => {
    const window = await lockedWindow()
    window.type('mine ')
    await window.settle()

    relay.refuse(room(0))
    window.connection.keepMine()
    await window.settle()

    expect([window.connection.refused.value, window.connection.conflict.value?.copyOnly, window.connection.conflict.value?.text, relay.heard(room(0)), window.calls.some(([call]) => call === 'conflict')]).toEqual([true, true, 'mine Hello', [], false])
  })

  test('a refused window that typed nothing shows no message', async () => {
    const window = await lockedWindow()

    relay.refuse(room(0))

    expect([window.connection.refused.value, window.connection.conflict.value]).toEqual([true, undefined])
  })
})

describe('Keep mine, Use theirs and Copy', () => {
  test('Keep mine starts a `keep` op whose target is the old doc, in the room the window is now in', async () => {
    const window = await lockedWindow()
    await restoredOver(window)

    window.connection.keepMine()
    await window.settle()
    const start = relay.heard(room(1)).at(-1) as { type: string, opId: string, op: { kind: string, room: string, update: Uint8Array } }
    const kept = new Y.Doc()
    Y.applyUpdate(kept, start.op.update)

    expect([start.type, start.op.kind, start.op.room, textOf(kept), window.connection.conflict.value, window.connection.keeping.value?.opId === start.opId, window.calls.at(-1)]).toEqual(['start', 'keep', siteRoom(1), 'mine Hello', undefined, true, ['resolved']])
  })

  test('Keep mine after an Enter and a heading change carries that window\'s version whole: every word once, in order', async () => {
    const window = await lockedWindow()
    const lastSave = relay.save(room(0))
    const fragment = window.doc().getXmlFragment('default')
    window.doc().transact(() => {
      const paragraph = fragment.get(0) as Y.XmlElement
      ;(paragraph.get(0) as Y.XmlText).delete(3, 2)
      const heading = new Y.XmlElement('heading')
      heading.setAttribute('level', '2')
      heading.insert(0, [new Y.XmlText('lo there')])
      fragment.insert(1, [heading])
    })
    await window.settle()
    relay.lock(room(0), 'op-1')
    await window.settle()
    relay.unlock(room(0), { opId: 'op-1', epoch: 1, base: lastSave })
    await window.settle()

    window.connection.keepMine()
    await window.settle()
    const start = relay.heard(room(1)).at(-1) as { op: { update: Uint8Array } }
    const kept = new Y.Doc()
    Y.applyUpdate(kept, start.op.update)

    expect(textOf(kept)).toBe('Hel lo there')
  })

  test('after Keep mine, the window\'s next unlock for that op ends the keep, and others see "X kept their version"', async () => {
    const window = await lockedWindow()
    await restoredOver(window)
    window.connection.keepMine()
    await window.settle()
    const { opId } = relay.heard(room(1)).at(-1) as { opId: string }

    relay.lock(room(1), opId)
    await window.settle()
    relay.unlock(room(1), { opId, epoch: 2, base: relay.save(room(1)) })
    await window.settle()
    relay.lock(room(2), 'op-9')
    await window.settle()
    relay.unlock(room(2), { opId: 'op-9', epoch: 3, base: relay.save(room(2)), notice: 'Ann kept their version' })
    await window.settle()

    expect([window.connection.keeping.value, window.connection.conflict.value, window.connection.notice.value]).toEqual([undefined, undefined, 'Ann kept their version'])
  })

  test('a keep whose unlock leaves the room as it was, as when its fail went to a room the window had left, shows the message again, and one whose text is already there ends quietly', async () => {
    const window = await lockedWindow()
    await restoredOver(window)
    window.connection.keepMine()
    await window.settle()
    const { opId } = relay.heard(room(1)).at(-1) as { opId: string }
    relay.lock(room(1), opId)
    await window.settle()
    relay.unlock(room(1), { opId, epoch: 1, base: relay.save(room(1)) })
    await window.settle()
    const lost = [window.connection.keeping.value, window.connection.conflict.value?.text]

    window.connection.keepMine()
    await window.settle()
    const again = (relay.heard(room(1)).at(-1) as { opId: string }).opId
    relay.lock(room(1), again)
    await window.settle()
    relay.typeElsewhere(room(1), 'mine Hello', 0)
    relay.roomDoc(room(1)).transact(() => ((relay.roomDoc(room(1)).getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText).delete(10, 'Restored'.length))
    relay.unlock(room(1), { opId: again, epoch: 1, base: relay.save(room(1)) })
    await window.settle()

    expect([lost, [window.text(), window.connection.keeping.value, window.connection.conflict.value]]).toEqual([[undefined, 'mine Hello'], ['mine Hello', undefined, undefined]])
  })

  test('after a keep fails, as when its cut met an outside write, the window gets the message again with the same words', async () => {
    const window = await lockedWindow()
    await restoredOver(window)
    window.connection.keepMine()
    await window.settle()
    const { opId } = relay.heard(room(1)).at(-1) as { opId: string }

    relay.fail(room(1), opId, 'outside')

    expect([window.connection.keeping.value, window.connection.conflict.value?.text]).toEqual([undefined, 'mine Hello'])
  })

  test('a keep sent to the draft beside it moves the window to the draft with the message still open, and Keep mine there starts a keep in the draft', async () => {
    const window = await lockedWindow()
    await restoredOver(window)
    window.connection.keepMine()
    await window.settle()
    const { opId } = relay.heard(room(1)).at(-1) as { opId: string }
    relay.seeds[room(0, DRAFT_TEXT)] = '<p>Draft</p>'

    relay.fail(room(1), opId, 'moved')
    relay.moved(room(1), 0, DRAFT)
    await window.settle()
    const shown = window.connection.conflict.value?.text
    window.connection.keepMine()
    await window.settle()
    const start = relay.heard(room(0, DRAFT_TEXT)).at(-1) as { op: { kind: string, room: string, update: Uint8Array } }
    const kept = new Y.Doc()
    Y.applyUpdate(kept, start.op.update)

    expect([window.connection.shared.value?.text, shown, start.op.kind, start.op.room, textOf(kept)]).toEqual([DRAFT_TEXT, 'mine Hello', 'keep', siteRoom(0, DRAFT_TEXT), 'mine Hello'])
  })

  test('Use theirs discards the old doc, changes nothing in the text and leaves nothing of this window to save', async () => {
    const window = await lockedWindow()
    await restoredOver(window)
    const old = window.connection.conflict.value!.doc
    const sent = relay.heard().length

    window.connection.useTheirs()
    await window.settle()

    expect([window.connection.conflict.value, old.isDestroyed, relay.text(room(1)), relay.heard().length - sent, window.calls.slice(-2)]).toEqual([undefined, true, 'Restored', 0, [['resolved'], ['saved']]])
  })

  test('Copy copies the old doc\'s text and leaves the message open', async () => {
    const window = await lockedWindow()
    await restoredOver(window)

    await window.connection.copy()

    expect([window.copied, window.connection.conflict.value?.text]).toEqual([['mine Hello'], 'mine Hello'])
  })

  test('closing or unmounting with the message open loses the words (a Known limit)', async () => {
    const window = await lockedWindow()
    await restoredOver(window)
    const old = window.connection.conflict.value!.doc
    const sent = relay.heard().length

    window.connection.disconnect()
    await window.settle()

    expect([window.connection.conflict.value, old.isDestroyed, relay.heard().length - sent]).toEqual([undefined, true, 0])
  })
})

describe('the words a window\'s message holds', () => {
  test('typing into the old doc after the switch never reaches the new room', async () => {
    const window = await lockedWindow()
    await restoredOver(window)

    typeInto(window.connection.conflict.value!.doc, 'late ')
    await window.settle()

    expect([relay.text(room(1)), relay.text(room(0))]).toEqual(['Restored', 'mine Hello'])
  })
})
