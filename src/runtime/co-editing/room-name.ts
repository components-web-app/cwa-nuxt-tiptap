// Names the room a version of a shared text is edited in, `<site>/<versionIri>#<field>@<epoch>`, and reads a name back.
export interface Room { site: string, iri: string, field: string, epoch: number }

const NAME = /^([^/#@]+)(\/[^#@]*)#([^/#@]+)@(0|[1-9]\d*)$/

export function parseRoom(name: string): Room | undefined {
  const match = NAME.exec(name)
  if (!match) {
    return undefined
  }
  const epoch = Number(match[4])
  return Number.isSafeInteger(epoch) ? { site: match[1]!, iri: match[2]!, field: match[3]!, epoch } : undefined
}

export function roomName(room: Room) {
  const name = `${room.site}${room.iri}#${room.field}@${room.epoch}`
  const parsed = parseRoom(name)
  if (!parsed || parsed.site !== room.site || parsed.iri !== room.iri || parsed.field !== room.field || parsed.epoch !== room.epoch) {
    throw new Error(`A room cannot be named from ${JSON.stringify(room)}`)
  }
  return name
}
