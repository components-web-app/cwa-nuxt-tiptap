import { describe, expect, test } from 'vitest'
import { reportedSave } from './reported-save'

const refused = (status: number) => Object.assign(new Error(String(status)), { response: { status } })

describe('a save the server reports to the windows', () => {
  test('says it is saving before it asks the API, then saved with the API\'s answer', async () => {
    const heard: unknown[] = []
    const saved = await reportedSave(message => heard.push(JSON.parse(message)), async () => {
      heard.push('asked the API')
      return { '@id': '/_api/component/html_contents/1', '_metadata': { version: 4 } }
    })

    expect([heard, saved._metadata.version]).toEqual([[{ saving: true }, 'asked the API', { saved: { '@id': '/_api/component/html_contents/1', '_metadata': { version: 4 } } }], 4])
  })

  test('says it failed with the API\'s status, and still fails for the caller', async () => {
    const heard: unknown[] = []

    await expect(reportedSave(message => heard.push(JSON.parse(message)), async () => {
      throw refused(503)
    })).rejects.toThrow('503')
    expect(heard).toEqual([{ saving: true }, { failed: 503 }])
  })
})
