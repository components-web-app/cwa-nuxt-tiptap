// Tells the windows sharing a text that the server is saving it, then that it saved with the API's answer or failed; a refusal only to the refused person's own windows.
import { statusOf } from './api-errors'

const REFUSED = [401, 403]

export interface Windows { all: (message: string) => void, own: (message: string) => void }

export function reportFailed({ all, own }: Windows, error: unknown) {
  const status = statusOf(error)
  ;(REFUSED.includes(status!) ? own : all)(JSON.stringify({ failed: status ?? 0 }))
}

export function reportSaving({ all }: Windows) {
  all(JSON.stringify({ saving: true }))
}

export function reportSaved({ all }: Windows, saved: unknown) {
  all(JSON.stringify({ saved }))
}

export async function reportedSave<T>(windows: Windows, save: () => Promise<T>): Promise<T> {
  reportSaving(windows)
  try {
    const saved = await save()
    reportSaved(windows, saved)
    return saved
  }
  catch (error) {
    reportFailed(windows, error)
    throw error
  }
}
