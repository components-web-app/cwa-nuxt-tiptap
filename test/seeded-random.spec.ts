import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { seedRandom } from './utils/seeded-random'
import { newClientId } from '../src/runtime/server/access/grants'
import { forkOf } from '../src/runtime/server/text/fork'

function idsOf(seed: number) {
  seedRandom(seed)
  return [new Y.Doc().clientID, newClientId(), forkOf(new Y.Doc()).clientID]
}

describe('a seeded run', () => {
  test('the same seed gives the same client IDs, the server\'s own editor IDs and copies included', () => {
    expect([idsOf(775), idsOf(776)[1] !== idsOf(775)[1]]).toEqual([idsOf(775), true])
  })
})
