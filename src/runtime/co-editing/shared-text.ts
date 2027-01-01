// Names a field's shared text, the address its editors share it at, the one a window asks for its editor ID at, the one an action is started at, each under a site's base URL, the reasons a server closes or refuses one session with, the most editor IDs one join may name, an editor ID as issued with its grant and the pair a join's token names it by, the same in the browser and on the server.
export const COLLABORATION_ROUTE = '/_cwa/collaboration'
export const ID_ROUTE = `${COLLABORATION_ROUTE}/id`
export const OP_ROUTE = `${COLLABORATION_ROUTE}/op`
export const FORBIDDEN = 4403
export const CUT_REASON = 'cwa:cut'
export const GONE_REASON = 'cwa:gone'
export const UNAPPLIED_REASON = 'cwa:unapplied'
export const REDIS_REASON = 'cwa:redis'
export const TRY_AGAIN_REASON = 'cwa:try-again'
export const MAX_EDITOR_IDS = 64

export interface Issued { clientId: number, grant: string }

export const pairOf = ({ clientId, grant }: Issued) => `${clientId}.${grant}`

export const PAIR = /^(\d{1,16})\.(\d{1,15})\.([\w-]{43})$/

export const routeUnder = (baseURL: string, route: string) => `/${baseURL}/${route}`.replace(/\/{2,}/g, '/')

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
