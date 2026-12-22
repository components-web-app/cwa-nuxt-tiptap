// Tells the windows sharing a text that the server is saving it, then that it saved with the API's answer or failed; a refusal only to the refused person's own windows.
import { statusOf } from '../text/shared-field'

const REFUSED = [401, 403]

export async function reportedSave<T>({ all, own }: { all: (message: string) => void, own: (message: string) => void }, save: () => Promise<T>): Promise<T> {
  all(JSON.stringify({ saving: true }))
  try {
    const saved = await save()
    all(JSON.stringify({ saved }))
    return saved
  }
  catch (error) {
    const status = statusOf(error)
    ;(REFUSED.includes(status!) ? own : all)(JSON.stringify({ failed: status ?? 0 }))
    throw error
  }
}
