// Tells whether a text's state row was written for what the API now stores: its component version and the hash of its stored HTML.
import type { Row } from '../text/state-row'

export function staleRow(row: Pick<Row, 'forVersion' | 'htmlHash'>, stored: { version: number, html: string | null }, hash: (html: string | null) => string) {
  return row.forVersion !== stored.version || row.htmlHash !== hash(stored.html)
}
