// The plain request a window sends before each join for the editor ID it may write a text under: from the site's own pages, with the editor's cookie, for a text named by its published IRI and field at a gen, answered with the ID and its grant, or refused.
import { createError, defineEventHandler, getQuery, getRequestHeaders } from '#imports'
import { siteTextName } from '../../co-editing/shared-text'
import { collaborationServer } from '../collaboration-server'
import { headersOf, sameSite, siteHost, textFor } from './site-host'
import { visitorAddress } from './visitor-address'

const GEN = /^\d{1,10}$/

export default defineEventHandler(async (event) => {
  const headers = headersOf(getRequestHeaders(event))
  const cookie = headers.get('cookie')
  if (!sameSite(headers) || !cookie) {
    throw createError({ statusCode: 403 })
  }
  const { text, gen } = getQuery(event)
  const named = typeof text === 'string' ? textFor(siteTextName(siteHost(headers)!, text), headers) : undefined
  if (!named || typeof gen !== 'string' || !GEN.test(gen)) {
    throw createError({ statusCode: 400 })
  }
  const collaboration = await collaborationServer()
  if (!collaboration) {
    throw createError({ statusCode: 503 })
  }
  const issued = await collaboration.issue({ site: siteHost(headers)!, cookie, iri: named.iri, field: named.field, gen: Number(gen), address: visitorAddress({ headers } as Request, event.node.req.socket?.remoteAddress) })
  if (!issued) {
    throw createError({ statusCode: 403 })
  }
  return issued
})
