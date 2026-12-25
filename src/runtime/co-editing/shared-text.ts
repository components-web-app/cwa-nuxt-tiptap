// Names a field's shared text, the address its editors share it at and the one an action is started at, the same in the browser and on the server.
export const COLLABORATION_ROUTE = '/_cwa/collaboration'
export const OP_ROUTE = `${COLLABORATION_ROUTE}/op`
export const FORBIDDEN = 4403
export const ENDED = 4410
export const MOVED_REASON = 'cwa:moved'
export const ENDED_REASON = 'cwa:ended'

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
