// Checks that a served site refuses a cross-site co-editing socket, and lets a same-site one in only for Hocuspocus to refuse it without a cookie.
import { request } from 'node:http'

const [port] = process.argv.slice(2)
const site = `127.0.0.1:${port}`
const route = '/_cwa/collaboration'
const text = `${site}/component/html_contents/1#intro`

function fail(message) {
  console.error(message)
  process.exit(1)
}

function varUint(number) {
  const bytes = []
  while (number > 0x7F) {
    bytes.push((number & 0x7F) | 0x80)
    number >>>= 7
  }
  return [...bytes, number]
}

function varString(string) {
  const bytes = new TextEncoder().encode(string)
  return [...varUint(bytes.length), ...bytes]
}

function crossSiteStatus() {
  return new Promise((resolve, reject) => {
    const upgrade = request({ host: '127.0.0.1', port, path: route, headers: { 'connection': 'Upgrade', 'upgrade': 'websocket', 'origin': 'http://elsewhere.example', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', 'sec-websocket-version': '13' } })
    upgrade.on('response', response => resolve(response.statusCode))
    upgrade.on('upgrade', (_, socket) => {
      socket.destroy()
      resolve(101)
    })
    upgrade.on('error', reject)
    upgrade.end()
  })
}

function sameSiteAnswer() {
  return new Promise((resolve) => {
    const socket = new WebSocket(`ws://${site}${route}`, { headers: { origin: `http://${site}` } })
    socket.binaryType = 'arraybuffer'
    let opened = false
    const timer = setTimeout(() => {
      socket.close()
      resolve({ opened, answer: 'no answer within 10 seconds' })
    }, 10_000)
    const answer = (result) => {
      clearTimeout(timer)
      socket.close()
      resolve({ opened, ...result })
    }
    socket.addEventListener('open', () => {
      opened = true
      socket.send(new Uint8Array([...varString(text), 2, 0, ...varString('')]))
    })
    socket.addEventListener('message', ({ data }) => answer({ message: new Uint8Array(data) }))
    socket.addEventListener('close', ({ code }) => answer({ code }))
  })
}

const status = await crossSiteStatus()
status === 403 || fail(`Expected a cross-site socket to be refused with 403, not ${status}.`)

const { opened, message, code, answer } = await sameSiteAnswer()
opened || fail(`Expected a same-site socket to be let in, not ${answer ?? `a close with ${code}`}.`)
const denied = new Uint8Array([...varString(text), 2, 1, ...varString('permission-denied')])
const refused = message ? message.length === denied.length && message.every((byte, at) => byte === denied[at]) : code === 4403
refused || fail(`Expected Hocuspocus to refuse a socket with no cookie, not ${message ? `the message ${message}` : answer ?? `a close with ${code}`}.`)
console.log('The collaboration socket refuses a cross-site page, and a same-site one with no cookie.')
