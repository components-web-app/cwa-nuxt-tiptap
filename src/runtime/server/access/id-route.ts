// The plain POST a window sends before each join for the editor ID it may write a text under: from the site's own pages, with the editor's cookie, for a text named by its published IRI and field at a gen, answered for that person alone and kept by no cache, with the ID, its grant and that person's own user, refused, or as a server that can't be reached.
import { createError, defineEventHandler, readBody } from '#imports'
import { isCount } from '../../co-editing/protocol'
import { siteTextName } from '../../co-editing/shared-text'
import { collaborationServer } from '../collaboration-server'
import { sameSite, siteHost, textFor } from './site-host'
import { visitorAddress } from './visitor-address'

export default defineEventHandler(async (event) => {
  event.node.res.setHeader('cache-control', 'private, no-store')
  const headers = event.headers
  const cookie = headers.get('cookie')
  if (!sameSite(headers) || !cookie) {
    throw createError({ statusCode: 403 })
  }
  const { text, gen } = (await readBody(event).catch(() => undefined) ?? {}) as Record<string, unknown>
  const named = typeof text === 'string' ? textFor(siteTextName(siteHost(headers)!, text), headers) : undefined
  if (!named || !isCount(gen)) {
    throw createError({ statusCode: 400 })
  }
  const collaboration = await collaborationServer()
  if (!collaboration) {
    throw createError({ statusCode: 503 })
  }
  const issued = await collaboration.issue({ site: siteHost(headers)!, cookie, iri: named.iri, field: named.field, gen, address: visitorAddress(headers, event.node.req.socket?.remoteAddress) })
  if (typeof issued !== 'object') {
    throw createError({ statusCode: issued === 'refused' ? 403 : 503 })
  }
  return issued
})
