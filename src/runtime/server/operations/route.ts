// The plain request an admin's tab sends to start or finish an action on a text it holds no synced room for: from the site's own pages, with the admin's cookie, and answered once the text's owner says go, fail or done.
import { createError, defineEventHandler, getRequestHeaders, readBody } from '#imports'
import { collaborationServer } from '../collaboration-server'
import { sameSite, siteHost } from '../access/site-host'
import { readOpRequest } from './entry'

export default defineEventHandler(async (event) => {
  const headers = new Headers(Object.entries(getRequestHeaders(event)).flatMap(([name, value]): [string, string][] => value === undefined ? [] : [[name, String(value)]]))
  const cookie = headers.get('cookie')
  if (!sameSite(headers) || !cookie) {
    throw createError({ statusCode: 403 })
  }
  const request = readOpRequest(await readBody(event))
  if (!request) {
    throw createError({ statusCode: 400 })
  }
  const closed = new Promise(resolve => event.node.res.once('close', resolve))
  const collaboration = await collaborationServer()
  if (!collaboration) {
    throw createError({ statusCode: 503 })
  }
  return collaboration.operate({ site: siteHost(headers)!, cookie, closed, ...request })
})
