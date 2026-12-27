// Names the one room a shared text is edited in, `<site>/<publishedIri>#<field>@<gen>`, where gen counts the times its history was rebuilt from HTML, and reads a name back.
export interface Room { site: string, iri: string, field: string, gen: number }

const NAME = /^([^/#@]+)(\/[^#@]*)#([^/#@]+)@(0|[1-9]\d*)$/

export function parseRoom(name: string): Room | undefined {
  const match = NAME.exec(name)
  if (!match) {
    return undefined
  }
  const gen = Number(match[4])
  return Number.isSafeInteger(gen) ? { site: match[1]!, iri: match[2]!, field: match[3]!, gen } : undefined
}

export function roomName(room: Room) {
  const name = `${room.site}${room.iri}#${room.field}@${room.gen}`
  const parsed = parseRoom(name)
  if (!parsed || parsed.site !== room.site || parsed.iri !== room.iri || parsed.field !== room.field || parsed.gen !== room.gen) {
    throw new Error(`A room cannot be named from ${JSON.stringify(room)}`)
  }
  return name
}
