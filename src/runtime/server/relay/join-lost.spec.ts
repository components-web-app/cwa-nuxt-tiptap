import { describe, expect, test } from 'vitest'
import { roomName } from '../../co-editing/room-name'
import { createOwnerSite, LIVE, SITE } from '../../../../test/utils/owner-site'

const room = roomName({ site: SITE, iri: LIVE, field: 'html', gen: 0 })
const text = { site: SITE, iri: LIVE, field: 'html' }

async function logging() {
  const dropped: unknown[][] = []
  const site = await createOwnerSite({ relayHooks: () => ({ dropped: (conn, why) => void dropped.push([conn, why]) }) })
  return { site, dropped, relay: site.server('a').owning.relay }
}

describe('a relay telling its joins and what it drops', () => {
  test('a join says it joined', async () => {
    const { relay } = await logging()

    expect(await relay.join({ id: 'one', text, iri: LIVE, room, cookie: 'alice', user: '/_api/users/alice', canWrite: true })).toEqual({ joined: true })
  })

  test.each([['taken out as unconfirmed', 'unconfirmed'], ['left', 'leave']] as const)('a join %s while it is in progress says it didn\'t join, and what it is sent after is dropped and told', async (_, how) => {
    const { relay, dropped } = await logging()
    const joining = relay.join({ id: 'one', text, iri: LIVE, room, cookie: 'alice', user: '/_api/users/alice', canWrite: true })
    relay[how]('one')
    const answer = await joining

    relay.heard('one', { type: 'hello' })

    expect([answer, dropped]).toEqual([{ joined: false }, [['one', 'hello']]])
  })

  test.each([['refused by a check that fails', true], ['closed before its check answers', false]])('a start from a window %s is dropped and told', async (_, throws) => {
    const { site, dropped } = await logging()
    const alice = await site.open('a', 'alice')
    site.allowed = async () => {
      if (throws) {
        throw new Error('down')
      }
      alice.close()
      return true
    }

    alice.send({ type: 'start', opId: 'op-1', op: { kind: 'publish', iri: LIVE, targetIri: LIVE } })
    await site.advance(100)

    expect(dropped).toEqual([[alice.id, 'start']])
  })
})
