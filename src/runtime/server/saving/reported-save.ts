// Tells the windows sharing a text that the server is saving it, then that it saved with the API's answer or failed.
import { statusOf } from '../text/shared-field'

export async function reportedSave<T>(broadcast: (message: string) => void, save: () => Promise<T>): Promise<T> {
  broadcast(JSON.stringify({ saving: true }))
  try {
    const saved = await save()
    broadcast(JSON.stringify({ saved }))
    return saved
  }
  catch (error) {
    broadcast(JSON.stringify({ failed: statusOf(error) ?? 0 }))
    throw error
  }
}
