// Tells who made the last write a version of a shared text names, from the resources' metadata and the people present.
import type { CwaFieldSaver } from '#cwa/composables/cwa-field-saver'

export interface Writer { self: boolean, user?: NonNullable<Parameters<CwaFieldSaver['conflict']>[0]['user']> }

interface Metadata { version?: number, lastWrite?: { userId?: string } }
interface Peer { user: { id: string }, name: string, isSelf: boolean }

export interface WriterDeps {
  metadataOf: (iri: string) => unknown
  iri: () => string
  peers: () => Peer[]
  ownUserId: () => string | undefined
}

export function writerFor({ metadataOf, iri, peers, ownUserId }: WriterDeps) {
  function lastWriteOf(of: string) {
    const metadata = metadataOf(of) as Metadata | undefined
    return metadata?.lastWrite?.userId ? { version: metadata.version, userId: metadata.lastWrite.userId } : undefined
  }

  function writerOf(id: string): Writer | undefined {
    const [of, version] = id.split(' ')
    const written = lastWriteOf(of!)
    if (!written || String(written.version) !== version) {
      return undefined
    }
    const peer = peers().find(found => found.user.id === written.userId)
    return { self: written.userId === ownUserId(), ...(peer && { user: { id: written.userId, name: peer.name, isSelf: peer.isSelf } }) }
  }

  return {
    writerOf,
    lastWrite: () => lastWriteOf(iri()),
  }
}
