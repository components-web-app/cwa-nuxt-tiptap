// Refuses a window's message over 1 MB, so one window cannot grow a shared text past what the API stores.
import type { Connection, Extension } from '@hocuspocus/server'
import { FORBIDDEN } from '../../co-editing/shared-text'
import { refuse } from '../access/refuse'

export const MESSAGE_LIMIT = 1024 * 1024

function forbidden(connection?: Connection) {
  connection && refuse(connection)
  return Object.assign(new Error('Forbidden'), { code: FORBIDDEN, reason: 'Forbidden' })
}

export function limitMessages(): Extension {
  return {
    async beforeHandleMessage({ update, connection }) {
      if (update.byteLength > MESSAGE_LIMIT) {
        throw forbidden(connection)
      }
    },
  }
}
