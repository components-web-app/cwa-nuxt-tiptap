// Signs and reads a text's state blobs in specs with one secret, as every server of a site does with the site's own.
import { createStateBlobs, noAuthors } from '../../src/runtime/server/text/state-blob'
import type { StateBlob } from '../../src/runtime/server/text/state-blob'

export const TEST_SECRET = 'the secret every server of the test site shares'

export const blobs = createStateBlobs(TEST_SECRET)

export const encodeBlob = (blob: Omit<StateBlob, 'authors'> & Partial<Pick<StateBlob, 'authors'>>) => blobs.encode({ authors: noAuthors(), ...blob })

export const decodeBlob = (state: string | null | undefined) => blobs.decode(state)
