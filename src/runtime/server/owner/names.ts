// Names a shared text's lease, term, count of operations, the lock of the operation running, compaction, each server's presence and the prefix they all share, the owners of each generation's editor IDs, the newest generation its room was opened at, and channels in Redis, each scoped to its site.
export interface Text { site: string, iri: string, field: string }

const idOf = ({ iri, field }: Text) => `${iri}#${field}`

export function namesOf(text: Text) {
  const id = `${text.site}:${idOf(text)}`
  return {
    lease: `${text.site}:owner:${idOf(text)}`,
    term: `${text.site}:term:${idOf(text)}`,
    ops: `${text.site}:ops:${idOf(text)}`,
    lock: `${text.site}:lock:${idOf(text)}`,
    compact: `${text.site}:compact:${idOf(text)}`,
    here: (server: string) => `${text.site}:here:${idOf(text)}:${server}`,
    present: `${text.site}:here:${idOf(text)}:`,
    authors: (gen: number) => `${text.site}:authors:${idOf(text)}:${gen}`,
    gen: `${text.site}:gen:${idOf(text)}`,
    op: `${text.site}:op:${idOf(text)}`,
    id,
  }
}

export const relayChannel = (site: string, server: string) => `${site}:relay:${server}`
