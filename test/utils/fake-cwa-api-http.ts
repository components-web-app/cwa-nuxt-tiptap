// The one fake of the CWA API served over HTTP, for a site that reaches its API through a real socket.
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { FakeCwaApi } from './fake-cwa-api'

export async function answer(fake: FakeCwaApi, request: IncomingMessage, response: ServerResponse, path = request.url ?? '/') {
  let text = ''
  for await (const chunk of request) {
    text += chunk
  }
  const headers = Object.fromEntries(Object.entries(request.headers).flatMap(([name, value]): [string, string][] => typeof value === 'string' ? [[name, value]] : []))
  const send = (status: number, body?: unknown) => {
    const version = (body as { _metadata?: { version?: number } } | undefined)?._metadata?.version
    response.writeHead(status, { 'content-type': 'application/ld+json', ...(version !== undefined && { etag: `"${version}"` }) })
    response.end(body === undefined ? undefined : JSON.stringify(body))
  }
  try {
    const method = request.method ?? 'GET'
    const item = fake.handle(headers.cookie ?? '', path, { method, headers, body: text ? JSON.parse(text) : undefined })
    send(method === 'DELETE' ? 204 : method === 'POST' ? 201 : 200, item)
  }
  catch (error) {
    const { statusCode, data } = error as { statusCode?: number, data?: unknown }
    statusCode ? send(statusCode, data) : send(501, { detail: (error as Error).message })
  }
}

export async function serveFakeCwaApi(fake: FakeCwaApi) {
  const server = createServer((request, response) => answer(fake, request, response))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    stop: () => new Promise(resolve => server.close(resolve)),
  }
}
