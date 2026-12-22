// Names a field's shared text and the address its editors share it at, the same in the browser and on the server.
export const COLLABORATION_ROUTE = '/_cwa/collaboration'
export const FORBIDDEN = 4403

const NAME = /^((?:[\w-]+\.)*[\w-]+(?::\d{1,5})?|\[[\da-f:.]+\](?::\d{1,5})?)(\/[\w/-]+)#(\w+)$/i

export function sharedTextName(iri: string, field: string) {
  return `${iri}#${field}`
}

export function siteTextName(host: string, text: string) {
  return `${host}${text}`
}

export function readSharedTextName(name: string) {
  const [, host, iri, field] = NAME.exec(name) ?? []
  return host && iri && field ? { host, iri, field } : undefined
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
