// Tells one connection to a text it is refused, so its editor goes read-only at once, then closes it as forbidden.
import { OutgoingMessage } from '@hocuspocus/server'
import type { Connection } from '@hocuspocus/server'
import { FORBIDDEN } from '../../co-editing/shared-text'

export function refuse(connection: Connection) {
  connection.send(new OutgoingMessage(connection.messageAddress).writePermissionDenied('Forbidden').toUint8Array())
  connection.close({ code: FORBIDDEN, reason: 'Forbidden' })
}
