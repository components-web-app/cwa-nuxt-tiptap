// Signs and reads a text's state blobs in specs with one secret, as every server of a site does with the site's own, for the text most specs share unless told another.
import { createStateBlobs, noAuthors } from '../../src/runtime/server/text/state-blob'
import type { StateBlob } from '../../src/runtime/server/text/state-blob'
import type { Text } from '../../src/runtime/server/owner/names'

export const TEST_SECRET = 'the secret every server of the test site shares'

export const TEST_TEXT: Text = { site: 'example.com', iri: '/_api/component/html_contents/1', field: 'html' }

export const siteBlobs = createStateBlobs(TEST_SECRET)

export const blobs = siteBlobs.of(TEST_TEXT)

export const encodeBlob = (blob: Omit<StateBlob, 'authors'> & Partial<Pick<StateBlob, 'authors'>>, htmlHash: string, text = TEST_TEXT) => siteBlobs.of(text).encode({ authors: noAuthors(), ...blob }, htmlHash)

export const decodeBlob = (state: string | null | undefined, htmlHash: string | undefined, text = TEST_TEXT) => siteBlobs.of(text).decode(state, htmlHash ?? '')
