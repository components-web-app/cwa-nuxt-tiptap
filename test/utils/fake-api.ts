import type { $Fetch } from 'ofetch'

export interface FakeComponent { iri: string, html: Record<string, string | null>, version: number, published: boolean, draft?: string, publishedResource?: string }

interface Row { iri: string, component: string, field: string, state: string, htmlHash: string, version: number }

export interface Call { cookie: string, method: string, path: string, body?: any, ifMatch?: string }

export class FakeApi {
  readonly components = new Map<string, FakeComponent>()
  readonly rows: Row[] = []
  readonly calls: Call[] = []
  readonly users = new Map<string, { '@id': string, 'username': string }>()
  readonly refused = new Set<string>()
  down = false

  component(iri: string, html: string | null, field = 'html') {
    this.components.set(iri, { iri, html: { [field]: html }, version: 1, published: true })
    return this
  }

  user(cookie: string, name: string) {
    this.users.set(cookie, { '@id': `/_/users/${name}`, 'username': name })
    return this
  }

  writeOutside(iri: string, html: string, field = 'html') {
    const component = this.components.get(iri)!
    component.html[field] = html
    component.version++
  }

  writes(cookie?: string) {
    return this.calls.filter(call => call.method === 'PATCH' && (!cookie || call.cookie === cookie))
  }

  fetchFor = (cookie: string) => ({ raw: (path: string, options: any) => this.answer(cookie, path, options) }) as unknown as $Fetch

  private async answer(cookie: string, path: string, { method = 'GET', query = {}, body, headers = {} }: any) {
    this.calls.push({ cookie, method, path, body, ifMatch: headers['if-match'] })
    if (this.down) {
      throw new Error('down')
    }
    const user = this.users.get(cookie)
    if (!user || this.refused.has(cookie)) {
      return { status: 401 }
    }
    if (path === '/me') {
      return { status: 200, _data: user }
    }
    if (path === '/_/collaboration_states') {
      return { status: 200, _data: { member: this.rows.filter(row => row.component === query.component && row.field === query.field).map(row => ({ '@id': row.iri, 'state': row.state, 'htmlHash': row.htmlHash, '_metadata': { version: row.version } })) } }
    }
    const component = this.components.get(path)
    if (!component) {
      return { status: 404 }
    }
    if (method === 'GET') {
      return { status: 200, _data: this.item(component) }
    }
    if (headers['if-match'] !== `"${component.version}"`) {
      return { status: 412 }
    }
    const states = body.collaborationStates as Record<string, { version?: number }> | undefined
    const stale = Object.entries(states ?? {}).some(([field, { version }]) => this.rows.find(row => row.component === (component.draft ?? component.iri) && row.field === field)?.version !== version)
    if (stale) {
      return { status: 412 }
    }
    const target = component.published && !component.draft ? this.makeDraft(component) : component
    for (const [field, value] of Object.entries(body)) {
      field === 'collaborationStates' ? this.writeRows(target.iri, value as any) : (target.html[field] = value as string)
    }
    target.version++
    return { status: 200, _data: this.item(target) }
  }

  private makeDraft(live: FakeComponent) {
    const iri = `${live.iri}-draft`
    const draft: FakeComponent = { iri, html: { ...live.html }, version: live.version, published: false, publishedResource: live.iri }
    this.components.set(iri, draft)
    live.draft = iri
    return draft
  }

  private writeRows(component: string, states: Record<string, { state: string, htmlHash: string, version?: number }>) {
    for (const [field, { state, htmlHash, version }] of Object.entries(states)) {
      const row = this.rows.find(one => one.component === component && one.field === field && one.version === version)
      row ? Object.assign(row, { state, htmlHash, version: row.version + 1 }) : this.rows.push({ iri: `/_/collaboration_states/${this.rows.length + 1}`, component, field, state, htmlHash, version: 1 })
    }
  }

  private item(component: FakeComponent) {
    return { '@id': component.iri, ...component.html, '_metadata': { version: component.version }, ...(component.draft && { draftResource: component.draft }), ...(component.publishedResource && { publishedResource: component.publishedResource }) }
  }
}
