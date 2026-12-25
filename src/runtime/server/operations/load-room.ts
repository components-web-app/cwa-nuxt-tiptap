// Loads a room at `@n` only once its version's row is at epoch n: an earlier row throws, so the provider tries again, and a later one answers that the room has moved.
import { parseRoom } from '../../co-editing/room-name'
import type { Row } from '../text/state-row'

export class RoomNotReady extends Error {}

export async function loadRoom(room: string, read: (iri: string) => Promise<Row | undefined>): Promise<{ y: Uint8Array } | { moved: number }> {
  const parsed = parseRoom(room)
  const row = parsed && await read(parsed.iri)
  if (!parsed || !row || row.epoch < parsed.epoch) {
    throw new RoomNotReady(`${room} is not seeded yet`)
  }
  return row.epoch > parsed.epoch ? { moved: row.epoch } : { y: row.y }
}
