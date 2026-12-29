// One fake of the CWA API, with the real one's rules for versions, drafts and collaboration states, held to them by test/contract/cwa-api.contract.ts.
import { httpError } from './http-error'
import { forVersionViolations, stateViolations } from './collaboration-state'
import { checkContributors } from './contributors-keys'

export const API = '/_api'
export const UNIQUE_ENTITY = '23bd9dbf-6b9b-41cd-a99e-4844bcf3077f'
export const UNRESOLVABLE_RELATION = '5c2e9a7d-3f1b-4e86-a0d4-8b7c6e1f2a93'
const STATES = `${API}/_/collaboration_states`
const HISTORY = `${API}/_/change_history_entries`
const ME = `${API}/me`

export interface Version { html: string, version: number }
export interface Draft extends Version { iri: string }
export interface State { state: string, htmlHash: string, version: number, forVersion?: number | null }
interface StoredState extends State { iri: string, owner: Owner, of: string, field: string, forVersion: number | null }
interface Resource { live: Version, draft?: Draft, publishable: boolean, drafts: number }
type Owner = 'component' | 'pageData'
type Role = 'admin' | 'user' | 'anonymous'

export interface Request { cookie: string, method: string, request: string, background: boolean }

export const bodyOf = (body: unknown): Record<string, any> | undefined => typeof body === 'string' ? JSON.parse(body) : body as Record<string, any> | undefined

export const userOf = (cookie: string) => `${API}/_/users/${cookie}`
export interface FetchOptions { method?: string, headers?: Record<string, string>, body?: any, query?: Record<string, unknown> }

export interface FakeApiOptions {
  iri?: string
  live?: Version
  draft?: Draft
  state?: State
  field?: string
  publishable?: boolean
  draftIri?: (published: string, made: number) => string
  saved?: (html: string) => void
  stores?: (html: string) => string
  type?: string
}

const ownerOf = (iri: string): Owner => iri.includes('/page_data/') ? 'pageData' : 'component'
const collectionOf = (iri: string) => iri.replace(/\/[^/]+$/, '')
const canonical = (path: string) => path.startsWith(`${API}/`) ? path : `${API}${path}`

export function createFakeCwaApi({ iri: main = `${API}/component/html_contents/1`, live = { html: '<p>Start</p>', version: 1 }, draft, state, field: mainField = 'html', publishable = true, draftIri = (published, made) => `${published}-draft-${made}`, saved = () => {}, stores = html => html, type = 'HtmlContent' }: FakeApiOptions = {}) {
  const resources = new Map<string, Resource>()
  const drafted = new Map<string, string>()
  const states = new Map<string, StoredState>()
  const collections = new Map<string, boolean>([[collectionOf(main), publishable]])
  const made = { states: 0, resources: 0 }

  const keyOf = (owner: Owner, of: string, field: string) => `${owner} ${of} ${field}`
  const mainResource = () => resources.get(main)!
  const dropStates = (of: string) => [...states].forEach(([key, stored]) => stored.of === of && states.delete(key))
  const setDraft = (resource: Resource, published: string, next: Draft | undefined) => {
    resource.draft && resource.draft.iri !== next?.iri && dropStates(resource.draft.iri)
    resource.draft && drafted.delete(resource.draft.iri)
    resource.draft = next
    next && drafted.set(next.iri, published)
  }
  const versionAt = (iri: string) => {
    const found = locate(iri)
    return found && (found.isDraft ? found.resource.draft! : found.resource.live)
  }
  const seed = (of: string, field: string, next: State | undefined) => {
    const key = keyOf(ownerOf(of), of, field)
    next ? states.set(key, { iri: states.get(key)?.iri ?? `${STATES}/${++made.states}`, owner: ownerOf(of), of, field, ...next, forVersion: next.forVersion === undefined ? versionAt(of)!.version : next.forVersion }) : states.delete(key)
  }

  const api = {
    get live() {
      return mainResource().live
    },
    set live(next: Version) {
      mainResource().live = next
    },
    get draft() {
      return mainResource().draft
    },
    set draft(next: Draft | undefined) {
      setDraft(mainResource(), main, next)
    },
    get state(): StoredState | undefined {
      return api.stateOf(main)
    },
    set state(next: State | undefined) {
      seed(main, mainField, next)
    },
    get draftState(): StoredState | undefined {
      const at = mainResource()?.draft
      return at && api.stateOf(at.iri)
    },
    set draftState(next: State | undefined) {
      seed(mainResource().draft!.iri, mainField, next)
    },
    stateOf(iri: string, field = mainField): StoredState | undefined {
      return states.get(keyOf(ownerOf(iri), iri, field))
    },
    gone: new Set<string>(),
    history: {} as Record<string, { user: { username: string | null } | null, agent: { name: string | null } | null }[]>,
    requests: [] as Request[],
    signed: [] as { iri: string, version: number, sub: string, contributors: string[] }[],
    claimsRefused: 0,
    roles: {} as Record<string, Role>,
    users: {} as Record<string, string | null>,
    refuse: {} as Record<string, { writes?: number, all?: number }>,
    down: false,
    servesLive: false,
    conflicts: 0,
    racesNextState: false,
    publish() {
      const resource = mainResource()
      if (!resource.draft) {
        return false
      }
      publishDraft(resource, main)
      return true
    },
    discard() {
      const resource = mainResource()
      if (!resource.draft) {
        return false
      }
      api.gone.add(resource.draft.iri)
      setDraft(resource, main, undefined)
      return true
    },
    remove(iri: string) {
      const resource = resources.get(iri)
      resource?.draft && api.gone.add(resource.draft.iri)
      resource?.draft && drafted.delete(resource.draft.iri)
      dropStates(iri)
      resource?.draft && dropStates(resource.draft.iri)
      resources.delete(iri)
      api.gone.add(iri)
    },
    add(iri: string, html: string, { publishable: kind = false } = {}) {
      resources.set(iri, { live: { html, version: 1 }, publishable: kind, drafts: 0 })
      collections.set(collectionOf(iri), kind)
      return iri
    },
  }

  resources.set(main, { live, publishable, drafts: 0 })
  draft && (api.draft = draft)
  state && (api.state = state)

  const roleOf = (cookie: string): Role => api.roles[cookie] ?? (cookie ? 'admin' : 'anonymous')
  const refusedAs = (status: number, request: string, method: string, data?: unknown) => httpError(status, data, { request, method })

  function locate(iri: string) {
    const published = drafted.get(iri)
    const resource = resources.get(published ?? iri)
    return resource && { resource, published: published ?? iri, isDraft: !!published }
  }

  function itemOf(published: string, resource: Resource, asDraft: boolean) {
    const at = asDraft ? resource.draft! : resource.live
    return {
      '@id': asDraft ? resource.draft!.iri : published,
      '@type': type,
      [mainField]: at.html,
      ...(asDraft ? { publishedResource: published } : resource.draft && { draftResource: resource.draft.iri }),
      '_metadata': { version: at.version, ...(resource.publishable && { publishable: { published: !asDraft } }) },
    }
  }

  const stateItem = (stored: StoredState) => ({ '@id': stored.iri, '@type': 'CollaborationState', [stored.owner]: stored.of, 'field': stored.field, 'state': stored.state, 'htmlHash': stored.htmlHash, 'forVersion': stored.forVersion, '_metadata': { version: stored.version } })

  function publishDraft(resource: Resource, published: string, html = resource.draft!.html) {
    api.gone.add(resource.draft!.iri)
    resource.live = { html, version: resource.live.version + 1 }
    setDraft(resource, published, undefined)
  }

  function checked(ifMatch: string | undefined, version: number, refuse: () => never) {
    ifMatch !== undefined && ifMatch !== '*' && ifMatch !== `"${version}"` && refuse()
  }

  function resourceRequest(role: Role, iri: string, method: string, ifMatch: string | undefined, query: Record<string, unknown>, body: Record<string, any> | undefined, request: string) {
    const found = locate(iri)
    const publishedRequest = ['true', '1'].includes(String(query.published ?? ''))
    const draftRequest = role === 'admin' && !publishedRequest
    if (!found || (found.isDraft && !draftRequest)) {
      throw refusedAs(404, request, method)
    }
    const { resource, published, isDraft } = found
    if (method === 'GET') {
      return itemOf(published, resource, !!resource.draft && draftRequest && (isDraft || !api.servesLive))
    }
    if (role !== 'admin') {
      throw refusedAs(role === 'anonymous' ? 401 : 403, request, method)
    }
    const toDraft = !!resource.draft && draftRequest
    const current = toDraft ? resource.draft! : resource.live
    if (api.conflicts > 0 && method === 'PATCH') {
      api.conflicts--
      throw refusedAs(412, request, method, itemOf(published, resource, toDraft))
    }
    toDraft && !isDraft && ifMatch !== undefined && (() => {
      throw refusedAs(412, request, method, itemOf(published, resource, true))
    })()
    checked(ifMatch, current.version, () => {
      throw refusedAs(412, request, method, itemOf(published, resource, toDraft))
    })
    if (method === 'DELETE') {
      if (!toDraft) {
        throw new Error(`The fake API does not model deleting ${iri}`)
      }
      api.gone.add(resource.draft!.iri)
      setDraft(resource, published, undefined)
      return undefined
    }
    if (method !== 'PATCH') {
      throw new Error(`The fake API does not model ${method} ${iri}`)
    }
    const html = (body && mainField in body ? stores(body[mainField]) : current.html) as string
    const writes = (body?.collaborationStates ?? {}) as Record<string, Record<string, unknown>>
    const violations = Object.entries(writes).flatMap(([field, write]) => writeViolations(body!, field, write))
    if (violations.length) {
      throw refusedAs(422, request, method, { violations })
    }
    if (toDraft && body?.publishedAt === 'now') {
      if (Object.keys(writes).length) {
        throw new Error('The fake API does not model a publish carrying collaborationStates')
      }
      publishDraft(resource, published, html)
      saved(html)
      return itemOf(published, resource, false)
    }
    const makesDraft = !toDraft && resource.publishable && !publishedRequest
    const owner = ownerOf(published)
    const storedAt = (of: string, field: string) => states.get(keyOf(owner, of, field))
    Object.entries(writes).some(([field, write]) => (makesDraft ? undefined : storedAt(toDraft ? resource.draft!.iri : published, field)?.version) !== (write.version ?? undefined)) && (() => {
      throw refusedAs(412, request, method, itemOf(published, resource, toDraft))
    })()
    if (makesDraft) {
      setDraft(resource, published, { iri: draftIri(published, ++resource.drafts), html, version: 1 })
    }
    else if (html !== current.html) {
      Object.assign(current, { html, version: current.version + 1 })
    }
    const [of, written] = makesDraft || toDraft ? [resource.draft!.iri, resource.draft!] : [published, resource.live]
    Object.entries(writes).forEach(([field, write]) => {
      const stored = storedAt(of, field)
      states.set(keyOf(owner, of, field), { iri: stored?.iri ?? `${STATES}/${++made.states}`, owner, of, field, state: write.state as string, htmlHash: write.htmlHash as string, version: (stored?.version ?? 0) + 1, forVersion: written.version })
    })
    saved(html)
    return itemOf(published, resource, toDraft || makesDraft)
  }

  function writeViolations(body: Record<string, any>, field: string, write: Record<string, unknown>) {
    const at = `collaborationStates[${field}]`
    if (field !== mainField || !(field in body)) {
      return [{ propertyPath: at, message: `The state for "${field}" must be written with that field.` }]
    }
    return [
      ...stateViolations(write).map(violation => ({ ...violation, propertyPath: `${at}.${violation.propertyPath}` })),
      ...(write.version !== undefined && write.version !== null && !(Number.isInteger(write.version) && (write.version as number) >= 1) ? [{ propertyPath: `${at}.version`, message: 'This value should be between 1 and 2147483647.' }] : []),
    ]
  }

  function statesRequest(role: Role, iri: string, method: string, ifMatch: string | undefined, query: Record<string, unknown>, body: Record<string, any> | undefined, request: string) {
    if (role !== 'admin') {
      throw refusedAs(role === 'anonymous' ? 401 : 403, request, method)
    }
    if (iri === STATES && method === 'GET') {
      const wanted = (stored: StoredState) => (['component', 'pageData'] as const).every(owner => query[owner] === undefined || (stored.owner === owner && stored.of === query[owner])) && (query.field === undefined || stored.field === query.field)
      const member = [...states.values()].filter(wanted).map(stateItem)
      return { member, totalItems: member.length }
    }
    if (iri === STATES && method === 'POST') {
      return createState(body ?? {}, request)
    }
    const stored = [...states.values()].find(one => one.iri === iri)
    if (!stored) {
      throw refusedAs(404, request, method)
    }
    if (method === 'GET') {
      return stateItem(stored)
    }
    checked(ifMatch, stored.version, () => {
      throw refusedAs(412, request, method, stateItem(stored))
    })
    if (method === 'DELETE') {
      dropState(stored)
      return undefined
    }
    if (method !== 'PATCH') {
      throw new Error(`The fake API does not model ${method} ${iri}`)
    }
    const next = { state: stored.state, htmlHash: stored.htmlHash, forVersion: stored.forVersion, ...pick(body ?? {}, ['state', 'htmlHash', 'forVersion']) }
    const violations = [...stateViolations(next), ...forVersionViolations(next.forVersion, versionAt(stored.of)!.version, stored.forVersion)]
    if (violations.length) {
      throw refusedAs(422, request, method, { violations })
    }
    Object.assign(stored, next, { version: stored.version + 1 })
    return stateItem(stored)
  }

  const pick = (body: Record<string, any>, names: string[]) => Object.fromEntries(names.filter(name => body[name] !== undefined).map(name => [name, body[name]]))
  const dropState = (stored: StoredState) => states.delete(keyOf(stored.owner, stored.of, stored.field))

  function createState(body: Record<string, any>, request: string) {
    const owners = (['component', 'pageData'] as const).filter(owner => body[owner] !== undefined && body[owner] !== null)
    if (owners.length !== 1) {
      throw refusedAs(422, request, 'POST', { violations: [{ propertyPath: '', message: 'A state belongs to either a component or a page data.' }] })
    }
    const owner = owners[0]!
    const found = locate(String(body[owner]))
    if (!found || ownerOf(found.published) !== owner) {
      throw refusedAs(422, request, 'POST', { violations: [{ propertyPath: owner, code: UNRESOLVABLE_RELATION, message: `The item "${body[owner]}" does not exist.` }] })
    }
    const of = found.isDraft ? found.resource.draft!.iri : found.published
    const key = keyOf(owner, of, body.field)
    const existing = states.has(key)
    if (existing && api.racesNextState) {
      api.racesNextState = false
      throw refusedAs(500, request, 'POST', { detail: 'An exception occurred while executing a query: SQLSTATE[23505]: Unique violation' })
    }
    const violations = [
      ...(existing ? [{ propertyPath: owner, code: UNIQUE_ENTITY, message: owner === 'component' ? 'This component already has a state for this field.' : 'This page data already has a state for this field.' }] : []),
      ...stateViolations(body, body.field ?? ''),
      ...forVersionViolations(body.forVersion, versionAt(of)!.version),
    ]
    if (violations.length) {
      throw refusedAs(422, request, 'POST', { violations })
    }
    const stored: StoredState = { iri: `${STATES}/${++made.states}`, owner, of, field: body.field, state: body.state, htmlHash: body.htmlHash, version: 1, forVersion: body.forVersion }
    states.set(key, stored)
    return stateItem(stored)
  }

  function createResource(role: Role, collection: string, body: Record<string, any> | undefined, request: string) {
    if (role !== 'admin') {
      throw refusedAs(role === 'anonymous' ? 401 : 403, request, 'POST')
    }
    const kind = collections.get(collection)!
    if (kind && body?.publishedAt !== 'now') {
      throw new Error('The fake API models only a publishable resource created published')
    }
    return itemOf(api.add(`${collection}/made-${++made.resources}`, body?.[mainField] ?? null, { publishable: kind }), resources.get(`${collection}/made-${made.resources}`)!, false)
  }

  function handle(cookie: string, request: string, { method = 'GET', headers = {}, body: sent, query = {} }: FetchOptions = {}) {
    const body = bodyOf(sent)
    api.requests.push({ cookie, method, request, background: Object.keys(headers).some(name => name.toLowerCase() === 'x-cwa-background') })
    const refused = api.refuse[cookie]
    if (api.down) {
      throw refusedAs(503, request, method)
    }
    if (refused?.all || (refused?.writes && method !== 'GET')) {
      throw refusedAs((refused.all ?? refused.writes)!, request, method)
    }
    const [path, search] = request.split('?')
    const iri = canonical(path!)
    const asked = { ...Object.fromEntries(new URLSearchParams(search ?? '')), ...query }
    const ifMatch = Object.entries(headers).find(([name]) => name.toLowerCase() === 'if-match')?.[1]
    const role = roleOf(cookie)
    if (iri === HISTORY && method === 'GET') {
      if (role !== 'admin') {
        throw refusedAs(role === 'anonymous' ? 401 : 403, request, method)
      }
      const entries = api.history[String(asked.resource)] ?? []
      return { entries, totalItems: entries.length, itemsPerPage: 30, page: 1 }
    }
    if (iri === ME && method === 'GET') {
      const user = api.users[cookie] === undefined ? userOf(cookie) : api.users[cookie]
      if (role === 'anonymous' || !user) {
        throw refusedAs(401, request, method)
      }
      return { '@id': user, '@type': 'User' }
    }
    if (iri.startsWith(STATES)) {
      return statesRequest(role, iri, method, ifMatch, asked, body, request)
    }
    if (method === 'POST' && collections.has(iri)) {
      return createResource(role, iri, body, request)
    }
    const header = Object.entries(headers).find(([name]) => name.toLowerCase() === 'x-cwa-contributors')?.[1]
    const signed = header === undefined ? undefined : checkContributors(header, { method, path: path!, body: sent, ifMatch, user: api.users[cookie] === undefined ? userOf(cookie) : api.users[cookie] })
    if (header !== undefined && !signed) {
      api.claimsRefused++
      throw refusedAs(400, request, method, { 'title': 'An error occurred', 'detail': 'The contributors claim was refused.', 'reason': 'contributors_claim_refused', '@type': 'hydra:Error' })
    }
    const answered = resourceRequest(role, iri, method, ifMatch, asked, body, request)
    signed && api.signed.push({ iri, version: (answered as { _metadata?: { version?: number } })._metadata?.version ?? 0, ...signed })
    return answered
  }

  const fetchFor = (cookie: string) => async (request: string, options?: FetchOptions) => structuredClone(handle(cookie, request, options))

  return { api, handle, fetchFor, writesBy: () => api.requests.filter(({ method }) => method !== 'GET').map(({ cookie }) => cookie) }
}

export type FakeCwaApi = ReturnType<typeof createFakeCwaApi>
