import { describe, expect, test } from 'vitest'
import { reportedSave } from './reported-save'

const refused = (status: number) => Object.assign(new Error(String(status)), { response: { status } })

function windows() {
  const heard: { all: unknown[], own: unknown[] } = { all: [], own: [] }
  return { heard, tell: { all: (message: string) => heard.all.push(JSON.parse(message)), own: (message: string) => heard.own.push(JSON.parse(message)) } }
}

describe('a save the server reports to the windows', () => {
  test('says it is saving before it asks the API, then saved with the API\'s answer', async () => {
    const { heard, tell } = windows()
    const saved = await reportedSave(tell, async () => {
      heard.all.push('asked the API')
      return { '@id': '/_api/component/html_contents/1', '_metadata': { version: 4 } }
    })

    expect([heard.all, saved._metadata.version]).toEqual([[{ saving: true }, 'asked the API', { saved: { '@id': '/_api/component/html_contents/1', '_metadata': { version: 4 } } }], 4])
  })

  test('says it failed with the API\'s status, and still fails for the caller', async () => {
    const { heard, tell } = windows()

    await expect(reportedSave(tell, async () => {
      throw refused(503)
    })).rejects.toThrow('503')
    expect(heard).toEqual({ all: [{ saving: true }, { failed: 503 }], own: [] })
  })

  test.each([401, 403])('tells a refusal (%i) only to the windows of the person refused', async (status) => {
    const { heard, tell } = windows()

    await expect(reportedSave(tell, async () => {
      throw refused(status)
    })).rejects.toThrow(String(status))
    expect(heard).toEqual({ all: [{ saving: true }], own: [{ failed: status }] })
  })
})
