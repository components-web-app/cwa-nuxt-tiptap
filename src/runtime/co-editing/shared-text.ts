// Names a field's shared text and the address its editors share it at, the same in the browser and on the server.
export const COLLABORATION_ROUTE = '/_cwa/collaboration'

const NAME = /^(\/[\w/-]+)#(\w+)$/

export function sharedTextName(iri: string, field: string) {
  return `${iri}#${field}`
}

export function readSharedTextName(name: string) {
  const [, iri, field] = NAME.exec(name) ?? []
  return iri && field ? { iri, field } : undefined
}

export function encodeUpdate(update: Uint8Array) {
  let binary = ''
  for (const byte of update) {
    binary += String.fromCharCode(byte)
  }
  return btoa(binary)
}

export function decodeUpdate(encoded: string) {
  return Uint8Array.from(atob(encoded), char => char.charCodeAt(0))
}
