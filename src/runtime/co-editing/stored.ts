// Reads which stored version a shared text holds, as its server records it, the same in the browser and on the server.
import type * as Y from 'yjs'

export const STORED = 'cwa:stored'

export function storedDraft(doc: Y.Doc): { iri: string, htmls: string[] } | undefined {
  const places = [...doc.getMap<string>(STORED).entries()].filter(([key]) => key[0] === '@').map(([key, html]) => {
    const at = key.lastIndexOf(' ')
    return { iri: key.slice(1, at), version: Number(key.slice(at + 1)), html }
  })
  if (!places.length || places.some(({ iri }) => iri === 'l')) {
    return undefined
  }
  const { iri } = places.sort((a, b) => b.version - a.version)[0]!
  return { iri, htmls: places.filter(place => place.iri === iri).map(({ html }) => html) }
}
