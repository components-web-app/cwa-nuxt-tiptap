// Names a shared text's lease, term, count of operations, compaction, presence and channels in Redis, each scoped to its site.
export interface Text { site: string, iri: string, field: string }

const idOf = ({ iri, field }: Text) => `${iri}#${field}`

export function namesOf(text: Text) {
  const id = `${text.site}:${idOf(text)}`
  return {
    lease: `${text.site}:owner:${idOf(text)}`,
    term: `${text.site}:term:${idOf(text)}`,
    ops: `${text.site}:ops:${idOf(text)}`,
    compacting: `${text.site}:compacting:${idOf(text)}`,
    here: (server: string) => `${text.site}:here:${idOf(text)}:${server}`,
    op: `${text.site}:op:${idOf(text)}`,
    id,
  }
}

export const relayChannel = (site: string, server: string) => `${site}:relay:${server}`
