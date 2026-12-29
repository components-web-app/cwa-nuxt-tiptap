// The CWA API's rules the site's server relies on, each case named after the bundle test that shows it, for any API that claims them.
import { describe, expect, test } from 'vitest'
import type { $Fetch } from 'ofetch'
import { createFieldApi } from './field-client'
import { statusOf } from '../../src/runtime/server/saving/api-errors'

export const UNIQUE_ENTITY = '23bd9dbf-6b9b-41cd-a99e-4844bcf3077f'
export const UNRESOLVABLE_RELATION = '5c2e9a7d-3f1b-4e86-a0d4-8b7c6e1f2a93'

type Fetch = (request: string, options?: { method?: string, headers?: Record<string, string>, body?: unknown, query?: Record<string, string> }) => Promise<any>

export interface ContractApi {
  fetchFor: (cookie: string) => Fetch
  admin: string
  user?: string
  components: string
  plainComponents?: string
  pageData?: () => Promise<string>
  me?: string
  missing: () => Promise<string>
  racesNextState?: () => void
}

const STATES = '/_/collaboration_states'
const JSON_LD = { 'content-type': 'application/ld+json' }
const MERGE = { 'content-type': 'application/merge-patch+json' }

async function refusal(request: Promise<unknown>) {
  const error = await request.then(() => undefined, (error: unknown) => error)
  expect(error, 'the request was refused').toBeDefined()
  return { status: statusOf(error), data: (error as { data?: any }).data }
}

const versionOf = (item: any) => item?._metadata?.version as number | undefined

export function cwaApiContract(name: string, subject: () => Promise<ContractApi>) {
  describe(`the CWA API's rules, against ${name}`, () => {
    async function arrange() {
      const api = await subject()
      const admin = api.fetchFor(api.admin)
      const fields = createFieldApi(cookie => api.fetchFor(cookie) as unknown as $Fetch)
      const published = async (html = '<p>Live</p>') => (await admin(api.components, { method: 'POST', headers: JSON_LD, body: { html, publishedAt: 'now' } }))['@id'] as string
      const withDraft = async (html = '<p>Live</p>', draftHtml = '<p>Draft</p>') => {
        const live = await published(html)
        const draft = await admin(live, { method: 'PATCH', headers: MERGE, body: { html: draftHtml } })
        return { live, draft: draft['@id'] as string }
      }
      const state = (owner: Record<string, string>, field = 'html', body: Record<string, unknown> = {}) => admin(STATES, { method: 'POST', headers: JSON_LD, body: { ...owner, field, state: 'AQID', htmlHash: 'abc', forVersion: 1, ...body } })
      return { api, admin, fields, published, withDraft, state }
    }

    describe('the signed-in user, at /me', () => {
      test('names the person a cookie signs in by an @id, the same on each request and another for another person, and is 401 with no cookie', async () => {
        const { api } = await arrange()
        if (!api.me || !api.user) {
          return
        }
        const [first, again, other] = [await api.fetchFor(api.admin)(api.me), await api.fetchFor(api.admin)(api.me), await api.fetchFor(api.user)(api.me)]
        const { status } = await refusal(api.fetchFor('')(api.me))

        expect([typeof first['@id'], first['@id'] === again['@id'], first['@id'] === other['@id'], status]).toEqual(['string', true, false, 401])
      })
    })

    describe('IfMatchTest, on a component that is not publishable', () => {
      async function plain() {
        const world = await arrange()
        if (!world.api.plainComponents) {
          return
        }
        const iri = (await world.admin(world.api.plainComponents, { method: 'POST', headers: JSON_LD, body: { html: '<p>Theirs</p>' } }))['@id'] as string
        return { ...world, iri, version: versionOf(await world.fields.resource(world.api.admin, iri))! }
      }

      test('test_a_patch_whose_if_match_is_the_current_version_succeeds', async () => {
        const world = await plain()
        if (!world) {
          return
        }
        const written = await world.fields.write(world.api.admin, world.iri, world.version, { html: '<p>Edited</p>' })

        expect([written['@id'], written.html, versionOf(written)]).toEqual([world.iri, '<p>Edited</p>', world.version + 1])
      })

      test('test_a_patch_with_a_stale_if_match_is_412_with_the_current_resource_and_changes_nothing', async () => {
        const world = await plain()
        if (!world) {
          return
        }
        const { status, data } = await refusal(world.fields.write(world.api.admin, world.iri, world.version - 1, { html: '<p>Mine</p>' }))

        expect([status, data['@id'], data.html, versionOf(data), (await world.fields.resource(world.api.admin, world.iri)).html]).toEqual([412, world.iri, '<p>Theirs</p>', world.version, '<p>Theirs</p>'])
      })

      test('test_a_write_without_if_match_behaves_as_before', async () => {
        const world = await plain()
        if (!world) {
          return
        }
        const written = await world.admin(world.iri, { method: 'PATCH', headers: MERGE, body: { html: '<p>Mine</p>' } })

        expect([written.html, versionOf(written)]).toEqual(['<p>Mine</p>', world.version + 1])
      })
    })

    describe('DraftVersionTest, on a publishable component', () => {
      test('test_a_new_draft_starts_at_version_one_and_leaves_the_published_version', async () => {
        const { api, admin, fields, published } = await arrange()
        const live = await published()
        const version = versionOf(await fields.resource(api.admin, live))!

        const draft = await fields.write(api.admin, live, version, { html: '<p>Draft</p>' })

        expect([draft['@id'] === live, versionOf(draft), draft.publishedResource, versionOf(await admin(live, { query: { published: 'true' } }))]).toEqual([false, 1, live, version])
      })

      test('test_an_if_match_for_a_live_row_whose_write_goes_to_an_existing_draft_at_the_same_version_is_412_with_the_draft', async () => {
        const { api, fields, withDraft } = await arrange()
        const { live, draft } = await withDraft()

        const { status, data } = await refusal(fields.write(api.admin, live, 1, { html: '<p>Mine</p>' }))

        expect([status, data['@id'], versionOf(data), data.html, (await fields.resource(api.admin, draft)).html]).toEqual([412, draft, 1, '<p>Draft</p>', '<p>Draft</p>'])
      })

      test('test_an_if_match_for_a_live_row_whose_write_goes_to_an_existing_draft_at_another_version_is_412_with_the_draft', async () => {
        const { api, fields, withDraft } = await arrange()
        const { live, draft } = await withDraft()
        await fields.write(api.admin, draft, 1, { html: '<p>Draft 2</p>' })
        await fields.write(api.admin, draft, 2, { html: '<p>Draft 3</p>' })

        const { status, data } = await refusal(fields.write(api.admin, live, 3, { html: '<p>Mine</p>' }))

        expect([status, data['@id'], versionOf(data)]).toEqual([412, draft, 3])
      })

      test('test_a_patch_to_the_live_iri_without_if_match_still_edits_the_existing_draft', async () => {
        const { admin, withDraft } = await arrange()
        const { live, draft } = await withDraft()

        const written = await admin(live, { method: 'PATCH', headers: MERGE, body: { html: '<p>Mine</p>' } })

        expect([written['@id'], versionOf(written), written.html]).toEqual([draft, 2, '<p>Mine</p>'])
      })

      test('test_a_patch_to_the_drafts_iri_whose_if_match_is_the_drafts_version_edits_the_draft', async () => {
        const { api, fields, withDraft } = await arrange()
        const { draft } = await withDraft()

        const written = await fields.write(api.admin, draft, 1, { html: '<p>Mine</p>' })

        expect([written['@id'], versionOf(written), written.html]).toEqual([draft, 2, '<p>Mine</p>'])
      })

      test('test_a_patch_to_the_drafts_iri_with_a_stale_if_match_is_412', async () => {
        const { api, fields, withDraft } = await arrange()
        const { draft } = await withDraft()
        await fields.write(api.admin, draft, 1, { html: '<p>Theirs</p>' })

        const { status, data } = await refusal(fields.write(api.admin, draft, 1, { html: '<p>Mine</p>' }))

        expect([status, data['@id'], versionOf(data), data.html]).toEqual([412, draft, 2, '<p>Theirs</p>'])
      })

      test('test_publishing_through_the_drafts_iri_raises_the_published_version', async () => {
        const { api, admin, fields, withDraft } = await arrange()
        const { live, draft } = await withDraft()
        const version = versionOf(await admin(live, { query: { published: 'true' } }))!

        const publishedNow = await admin(draft, { method: 'PATCH', headers: { ...MERGE, 'if-match': '"1"' }, body: { publishedAt: 'now' } })

        expect([publishedNow['@id'], versionOf(publishedNow), publishedNow.html, (await refusal(fields.resource(api.admin, draft))).status]).toEqual([live, version + 1, '<p>Draft</p>', 404])
      })

      test('test_a_publish_with_a_stale_if_match_is_412_and_publishes_nothing', async () => {
        const { api, admin, fields, withDraft } = await arrange()
        const { live, draft } = await withDraft()
        await fields.write(api.admin, draft, 1, { html: '<p>Draft 2</p>' })

        const { status } = await refusal(admin(draft, { method: 'PATCH', headers: { ...MERGE, 'if-match': '"1"' }, body: { publishedAt: 'now' } }))

        expect([status, (await fields.resource(api.admin, draft))['@id'], (await admin(live, { query: { published: 'true' } })).html]).toEqual([412, draft, '<p>Live</p>'])
      })

      test('test_the_loser_of_the_first_edit_race_is_412_with_the_winners_draft, when the loser read the published version before the winner saved', async () => {
        const { api, fields, published } = await arrange()
        const live = await published()
        const [winner, loser] = [await fields.resource(api.admin, live), await fields.resource(api.admin, live)]
        await fields.write(api.admin, live, versionOf(winner), { html: '<p>Winner</p>' })

        const { status, data } = await refusal(fields.write(api.admin, live, versionOf(loser), { html: '<p>Loser</p>' }))

        expect([status, data.html, data.publishedResource]).toEqual([412, '<p>Winner</p>', live])
      })
    })

    describe('PublishableTest and UploadsTest: which version an admin reads, and a draft deleted', () => {
      test('test_a_user_with_draft_access_getting_a_published_resource_with_a_draft_gets_the_draft', async () => {
        const { api, fields, withDraft } = await arrange()
        const { live, draft } = await withDraft()

        const item: Record<string, any> = await fields.resource(api.admin, live)

        expect([item['@id'], item.publishedResource, item._metadata?.publishable?.published, item.html]).toEqual([draft, live, false, '<p>Draft</p>'])
      })

      test('an admin\'s read of the published IRI with published=false is the draft, by PublishableExtension::isDraftRequest', async () => {
        const { admin, withDraft } = await arrange()
        const { live, draft } = await withDraft()

        expect((await admin(live, { query: { published: 'false' } }))['@id']).toBe(draft)
      })

      test('test_a_user_getting_a_published_resource_with_a_draft_and_the_published_true_filter_gets_the_published_resource, as an admin', async () => {
        const { admin, withDraft } = await arrange()
        const { live } = await withDraft()

        const item = await admin(live, { query: { published: 'true' } })

        expect([item['@id'], item._metadata?.publishable?.published, item.html, 'publishedResource' in item]).toEqual([live, true, '<p>Live</p>', false])
      })

      test('an admin\'s read of the published IRI with published=true names its draft as draftResource, and names none once the draft is gone', async () => {
        const { api, admin, fields, withDraft } = await arrange()
        const { live, draft } = await withDraft()
        const before = await fields.resource(api.admin, live, { published: true })
        await admin(draft, { method: 'DELETE' })

        expect([before['@id'], before.draftResource, (await fields.resource(api.admin, live, { published: true })).draftResource ?? null]).toEqual([live, draft, null])
      })

      test('an admin\'s patch of the published IRI with published=true writes the published version and leaves its draft as it was', async () => {
        const { api, admin, fields, withDraft } = await arrange()
        const { live, draft } = await withDraft()
        const version = versionOf(await fields.resource(api.admin, live, { published: true }))

        const written = await fields.write(api.admin, live, version, { html: '<p>Live edited</p>' }, { published: true })

        expect([written['@id'], versionOf(written), written.html, (await admin(draft)).html]).toEqual([live, version! + 1, '<p>Live edited</p>', '<p>Draft</p>'])
      })

      test('test_a_user_with_draft_access_getting_a_draft_resource_with_the_published_true_filter_gets_a_404', async () => {
        const { admin, withDraft } = await arrange()
        const { draft } = await withDraft()

        expect((await refusal(admin(draft, { query: { published: 'true' } }))).status).toBe(404)
      })

      test('test_a_user_with_no_draft_access_getting_a_published_resource_with_a_draft_gets_the_published_resource', async () => {
        const { api, withDraft } = await arrange()
        if (!api.user) {
          return
        }
        const { live, draft } = await withDraft()
        const user = api.fetchFor(api.user)

        expect([(await user(live))['@id'], (await user(live, { query: { published: 'false' } }))['@id'], (await refusal(user(draft))).status]).toEqual([live, live, 404])
      })

      test('test_a_user_with_draft_access_updating_a_published_resource_with_no_draft_updates_and_returns_a_draft', async () => {
        const { admin, published } = await arrange()
        const live = await published()

        const draft = await admin(live, { method: 'PATCH', headers: MERGE, body: { html: '<p>Updated</p>' } })

        expect([draft['@id'] === live, draft.html, draft._metadata?.publishable?.published, draft.publishedResource]).toEqual([false, '<p>Updated</p>', false, live])
      })

      test('test_deleting_a_draft_keeps_the_stored_file_its_published_version_shares: the draft\'s IRI is gone and the published version is as it was', async () => {
        const { api, admin, fields, withDraft } = await arrange()
        const { live, draft } = await withDraft()

        await admin(draft, { method: 'DELETE' })

        const now = await fields.resource(api.admin, live)
        expect([(await refusal(fields.resource(api.admin, draft))).status, now['@id'], now.html, 'publishedResource' in now]).toEqual([404, live, '<p>Live</p>', false])
      })

      test('a write to a deleted draft\'s IRI is 404, and the next write to the published IRI makes a new draft with an IRI of its own', async () => {
        const { api, admin, fields, withDraft } = await arrange()
        const { live, draft } = await withDraft()
        await admin(draft, { method: 'DELETE' })

        const { status } = await refusal(fields.write(api.admin, draft, 1, { html: '<p>Late</p>' }))
        const next = await fields.write(api.admin, live, versionOf(await fields.resource(api.admin, live)), { html: '<p>Next</p>' })

        expect([status, next['@id'] === draft, next['@id'] === live, versionOf(next)]).toEqual([404, false, false, 1])
      })
    })

    describe('CollaborationStateTest', () => {
      test('test_an_admin_creates_a_state_for_a_component_with_the_agreed_shape', async () => {
        const { api, fields, published } = await arrange()
        const live = await published()

        const created = await fields.createState(api.admin, live, 'html', { state: 'AQID', htmlHash: 'abc', forVersion: 1 })

        expect([created.component, created.field, created.state, created.htmlHash, created.forVersion, versionOf(created), typeof created['@id'], 'pageData' in created]).toEqual([live, 'html', 'AQID', 'abc', 1, 1, 'string', false])
      })

      test('test_the_collection_filtered_by_component_and_field_returns_that_state', async () => {
        const { api, fields, published, state } = await arrange()
        const [component, other] = [await published(), await published()]
        await state({ component }, 'title')
        await state({ component: other }, 'html')
        const wanted = (await state({ component }, 'html'))['@id']

        expect((await fields.state(api.admin, component, 'html'))?.['@id']).toBe(wanted)
      })

      test('test_the_collection_is_empty_when_there_is_no_state, for another field, another component, or a component asked for as page data', async () => {
        const { api, fields, published, state } = await arrange()
        const [component, other] = [await published(), await published()]
        await state({ component }, 'title')

        expect([await fields.state(api.admin, component, 'html'), await fields.state(api.admin, other, 'title'), (await api.fetchFor(api.admin)(STATES, { query: { pageData: component, field: 'title' } })).member]).toEqual([undefined, undefined, []])
      })

      test('test_the_collection_filtered_by_page_data_and_field_returns_that_state', async () => {
        const { api, fields, published, state } = await arrange()
        if (!api.pageData) {
          return
        }
        const pageData = await api.pageData()
        const wanted = (await state({ pageData }, 'title'))['@id']
        await state({ component: await published() }, 'title')

        const found = await fields.state(api.admin, pageData, 'title')
        expect([found?.['@id'], found?.pageData]).toEqual([wanted, pageData])
      })

      test('test_the_same_component_holds_one_state_per_field', async () => {
        const { api, fields, published, state } = await arrange()
        const component = await published()
        await state({ component }, 'html')

        const created = await fields.createState(api.admin, component, 'title', { state: 'BBBB', htmlHash: 'abc', forVersion: 1 })

        expect(created.field).toBe('title')
      })

      test('test_a_second_state_for_the_same_component_and_field_is_422_on_component', async () => {
        const { api, fields, published, state } = await arrange()
        const component = await published()
        await state({ component }, 'html')

        const { status, data } = await refusal(fields.createState(api.admin, component, 'html', { state: 'BBBB', htmlHash: 'abc', forVersion: 1 }))

        expect([status, data.violations.map(({ propertyPath, code }: { propertyPath: string, code: string }) => [propertyPath, code])]).toEqual([422, [['component', UNIQUE_ENTITY]]])
      })

      test('test_a_second_state_for_the_same_page_data_and_field_is_422_on_page_data', async () => {
        const { api, fields, state } = await arrange()
        if (!api.pageData) {
          return
        }
        const pageData = await api.pageData()
        await state({ pageData }, 'title')

        const { status, data } = await refusal(fields.createState(api.admin, pageData, 'title', { state: 'BBBB', htmlHash: 'abc', forVersion: 1 }))

        expect([status, data.violations.map(({ propertyPath }: { propertyPath: string }) => propertyPath)]).toEqual([422, ['pageData']])
      })

      test('a second state for the same component and field, posted while the first is being stored, is a 500: ResourceVersionConflictStateProcessor rethrows the unique constraint, as only a draft insert is a conflict', async () => {
        const { api, fields, published } = await arrange()
        if (!api.racesNextState) {
          return
        }
        const component = await published()
        api.racesNextState()

        const [first, second] = await Promise.allSettled([
          fields.createState(api.admin, component, 'html', { state: 'AAAA', htmlHash: 'abc', forVersion: 1 }),
          fields.createState(api.admin, component, 'html', { state: 'BBBB', htmlHash: 'abc', forVersion: 1 }),
        ])

        expect([first.status, second.status === 'rejected' && statusOf(second.reason), (await fields.state(api.admin, component, 'html'))?.state]).toEqual(['fulfilled', 500, 'AAAA'])
      })

      test('test_a_component_iri_that_does_not_exist_is_a_violation_at_component', async () => {
        const { api, fields } = await arrange()
        const missing = await api.missing()

        const { status, data } = await refusal(fields.createState(api.admin, missing, 'html', { state: 'AQID', htmlHash: 'abc', forVersion: 1 }))

        expect([status, data.violations.map(({ propertyPath, code, message }: Record<string, string>) => [propertyPath, code, message])]).toEqual([422, [['component', UNRESOLVABLE_RELATION, `The item "${missing}" does not exist.`]]])
      })

      test('test_a_state_larger_than_8_mb_of_base64_is_refused', async () => {
        const { api, fields, published } = await arrange()
        const component = await published()

        const { status, data } = await refusal(fields.createState(api.admin, component, 'html', { state: 'A'.repeat(8388609), htmlHash: 'abc', forVersion: 1 }))

        expect([status, data.violations[0].propertyPath]).toEqual([422, 'state'])
      })

      test('a state with no htmlHash or no state is refused at that property, by the asserts in CollaborationState', async () => {
        const { api, fields, published } = await arrange()
        const component = await published()

        const refused = await Promise.all([{ state: 'AQID', htmlHash: null, forVersion: 1 }, { state: '', htmlHash: 'abc', forVersion: 1 }].map(async body => (await refusal(fields.createState(api.admin, component, 'html', body))).data.violations.map(({ propertyPath }: { propertyPath: string }) => propertyPath)))

        expect(refused).toEqual([['htmlHash'], ['state']])
      })

      test('test_a_state_of_8_mb_of_base64_is_stored_whole', async () => {
        const { api, fields, published } = await arrange()
        const component = await published()
        const whole = 'A'.repeat(8388608)

        await fields.createState(api.admin, component, 'html', { state: whole, htmlHash: 'abc', forVersion: 1 })

        expect((await fields.state(api.admin, component, 'html'))?.state === whole).toBe(true)
      })

      test('test_a_patch_whose_if_match_is_the_current_version_replaces_the_state', async () => {
        const { api, fields, published, state } = await arrange()
        const created = await state({ component: await published() })

        const written = await fields.write(api.admin, created['@id'], 1, { state: 'BBBB', htmlHash: 'def', forVersion: 1 })

        expect([written.state, written.htmlHash, versionOf(written)]).toEqual(['BBBB', 'def', 2])
      })

      test('test_a_patch_with_a_stale_if_match_is_412_with_the_current_state', async () => {
        const { api, fields, published, state } = await arrange()
        const created = await state({ component: await published() })
        await fields.write(api.admin, created['@id'], 1, { state: 'THEIRS', forVersion: 1 })

        const { status, data } = await refusal(fields.write(api.admin, created['@id'], 1, { state: 'MINE', forVersion: 1 }))

        expect([status, data['@id'], data.state, versionOf(data)]).toEqual([412, created['@id'], 'THEIRS', 2])
      })

      test('test_a_delete_removes_the_state', async () => {
        const { api, admin, fields, published, state } = await arrange()
        const component = await published()
        const created = await state({ component })

        await admin(created['@id'], { method: 'DELETE' })

        expect([await fields.state(api.admin, component, 'html'), (await refusal(admin(created['@id']))).status]).toEqual([undefined, 404])
      })

      test('test_a_state_without_for_version_is_refused', async () => {
        const { api, fields, published } = await arrange()
        const component = await published()

        const { status, data } = await refusal(fields.createState(api.admin, component, 'html', { state: 'AQID', htmlHash: 'abc' }))

        expect([status, data.violations[0].propertyPath, await fields.state(api.admin, component, 'html')]).toEqual([422, 'forVersion', undefined])
      })

      test('test_a_state_created_for_an_older_version_is_refused_and_nothing_is_stored', async () => {
        const { api, admin, fields } = await arrange()
        const component = await plainComponent(admin, api)
        if (!component) {
          return
        }
        await admin(component, { method: 'PATCH', headers: MERGE, body: { html: '<p>Changed</p>' } })

        const { status, data } = await refusal(fields.createState(api.admin, component, 'html', { state: 'AQID', htmlHash: 'abc', forVersion: 1 }))

        expect([status, data.violations[0].propertyPath, await fields.state(api.admin, component, 'html')]).toEqual([422, 'forVersion', undefined])
      })

      test('test_a_state_patch_for_the_current_version_is_stored', async () => {
        const { api, fields, published, state } = await arrange()
        const created = await state({ component: await published() })

        const written = await fields.write(api.admin, created['@id'], 1, { state: 'BBBB', forVersion: 1 })

        expect([written.state, written.forVersion]).toEqual(['BBBB', 1])
      })

      test('test_a_state_patch_for_an_older_version_than_its_stored_one_or_the_current_one_is_refused_and_changes_nothing', async () => {
        const { api, admin, fields, state } = await arrange()
        const component = await plainComponent(admin, api)
        if (!component) {
          return
        }
        const created = await state({ component })
        await admin(component, { method: 'PATCH', headers: MERGE, body: { html: '<p>Changed</p>' } })
        await admin(component, { method: 'PATCH', headers: MERGE, body: { html: '<p>Changed again</p>' } })

        const { status, data } = await refusal(fields.write(api.admin, created['@id'], 1, { state: 'BBBB', forVersion: 2 }))

        expect([status, data.violations[0].propertyPath, (await fields.state(api.admin, component, 'html'))?.state]).toEqual([422, 'forVersion', 'AQID'])
      })

      test('test_a_state_patch_without_for_version_keeps_the_stored_value_after_an_outside_write', async () => {
        const { api, admin, fields, state } = await arrange()
        const component = await plainComponent(admin, api)
        if (!component) {
          return
        }
        const created = await state({ component })
        await admin(component, { method: 'PATCH', headers: MERGE, body: { html: '<p>Changed</p>' } })

        const written = await fields.write(api.admin, created['@id'], 1, { state: 'FENCED' })

        expect([written.state, written.forVersion, (await fields.state(api.admin, component, 'html'))?.forVersion]).toEqual(['FENCED', 1, 1])
      })

      test('test_a_state_patch_resending_its_stored_for_version_keeps_it', async () => {
        const { api, admin, fields, state } = await arrange()
        const component = await plainComponent(admin, api)
        if (!component) {
          return
        }
        const created = await state({ component })
        await admin(component, { method: 'PATCH', headers: MERGE, body: { html: '<p>Changed</p>' } })

        await fields.write(api.admin, created['@id'], 1, { state: 'FENCED', forVersion: 1 })

        expect((await fields.state(api.admin, component, 'html'))?.forVersion).toBe(1)
      })

      test('test_after_an_outside_write_a_state_patch_for_the_new_version_is_stored', async () => {
        const { api, admin, fields, state } = await arrange()
        const component = await plainComponent(admin, api)
        if (!component) {
          return
        }
        const created = await state({ component })
        await admin(component, { method: 'PATCH', headers: MERGE, body: { html: '<p>Changed</p>' } })

        const written = await fields.write(api.admin, created['@id'], 1, { state: 'BBBB', htmlHash: 'changed', forVersion: 2 })

        expect([written.forVersion, (await fields.state(api.admin, component, 'html'))?.forVersion]).toEqual([2, 2])
      })

      test('test_a_state_patch_never_changes_the_component', async () => {
        const { api, fields, published, state } = await arrange()
        const component = await published()
        const created = await state({ component })

        await fields.write(api.admin, created['@id'], 1, { state: 'BBBB', html: '<p>Sneaked</p>', forVersion: 1 })

        const stored = await fields.resource(api.admin, component)
        expect([stored.html, versionOf(stored)]).toEqual(['<p>Live</p>', 1])
      })

      test('test_a_state_posted_for_a_draft_is_stored_on_the_draft', async () => {
        const { api, fields, withDraft } = await arrange()
        const { live, draft } = await withDraft()

        const created = await fields.createState(api.admin, draft, 'html', { state: 'AQID', htmlHash: 'abc', forVersion: 1 })

        expect([created.component, (await fields.state(api.admin, draft, 'html'))?.['@id'], await fields.state(api.admin, live, 'html')]).toEqual([draft, created['@id'], undefined])
      })

      test('test_a_draft_and_its_published_component_each_hold_their_own_state_per_field', async () => {
        const { api, fields, withDraft, state } = await arrange()
        const { live, draft } = await withDraft()
        await state({ component: live })

        const created = await fields.createState(api.admin, draft, 'html', { state: 'BBBB', htmlHash: 'abc', forVersion: 1 })

        expect([created.component, (await fields.state(api.admin, live, 'html'))?.state]).toEqual([draft, 'AQID'])
      })

      test('test_each_state_is_found_by_its_own_resources_iri', async () => {
        const { api, fields, withDraft, state } = await arrange()
        const { live, draft } = await withDraft()
        const publishedState = (await state({ component: live }))['@id']
        const draftState = (await state({ component: draft }))['@id']

        expect([(await fields.state(api.admin, live, 'html'))?.['@id'], (await fields.state(api.admin, draft, 'html'))?.['@id']]).toEqual([publishedState, draftState])
      })

      test('test_publishing_a_draft_deletes_its_state_and_keeps_the_published_state', async () => {
        const { api, admin, fields, withDraft, state } = await arrange()
        const { live, draft } = await withDraft()
        const publishedState = (await state({ component: live }))['@id']
        const draftState = (await state({ component: draft }))['@id']

        await admin(draft, { method: 'PATCH', headers: MERGE, body: { publishedAt: 'now' } })

        expect([(await fields.state(api.admin, live, 'html'))?.['@id'], (await refusal(admin(draftState))).status]).toEqual([publishedState, 404])
      })

      test('test_a_new_draft_after_a_publish_starts_with_no_state', async () => {
        const { api, admin, fields, withDraft, state } = await arrange()
        const { live, draft } = await withDraft()
        await state({ component: draft })
        await admin(draft, { method: 'PATCH', headers: MERGE, body: { publishedAt: 'now' } })

        const next = await admin(live, { method: 'PATCH', headers: MERGE, body: { html: '<p>New draft</p>' } })

        expect(await fields.state(api.admin, next['@id'], 'html')).toBeUndefined()
      })

      test('deleting a draft deletes its states and keeps the published component\'s, as each delete cascades to its own states only', async () => {
        const { api, admin, fields, withDraft, state } = await arrange()
        const { live, draft } = await withDraft()
        const publishedState = (await state({ component: live }))['@id']
        const draftState = (await state({ component: draft }))['@id']

        await admin(draft, { method: 'DELETE' })

        expect([(await fields.state(api.admin, live, 'html'))?.['@id'], (await refusal(admin(draftState))).status]).toEqual([publishedState, 404])
      })
    })

    describe('CollaborationStateWriteTest', () => {
      const write = (admin: Fetch, iri: string, body: Record<string, unknown>, version?: number) => admin(iri, { method: 'PATCH', headers: { ...MERGE, ...(version !== undefined && { 'if-match': `"${version}"` }) }, body })

      test('test_a_component_patch_with_a_new_state_creates_it_for_the_version_the_write_leaves', async () => {
        const { api, admin, fields } = await arrange()
        const component = await plainComponent(admin, api)
        if (!component) {
          return
        }

        const written = await write(admin, component, { html: '<p>After</p>', collaborationStates: { html: { state: 'AQID', htmlHash: 'after' } } }, 1)

        const stored = await fields.state(api.admin, component, 'html')
        expect([versionOf(written), written.html, stored?.component, stored?.field, stored?.state, stored?.htmlHash, stored?.forVersion]).toEqual([2, '<p>After</p>', component, 'html', 'AQID', 'after', 2])
      })

      test('test_a_component_patch_with_a_state_and_its_current_version_replaces_it', async () => {
        const { api, admin, fields, state } = await arrange()
        const component = await plainComponent(admin, api)
        if (!component) {
          return
        }
        await state({ component })

        await write(admin, component, { html: '<p>After</p>', collaborationStates: { html: { state: 'BBBB', htmlHash: 'after', version: 1 } } }, 1)

        const stored = await fields.state(api.admin, component, 'html')
        expect([stored?.state, stored?.htmlHash, stored?.forVersion, versionOf(stored)]).toEqual(['BBBB', 'after', 2, 2])
      })

      test('test_a_stale_state_version_refuses_the_whole_write_and_changes_neither', async () => {
        const { api, admin, fields, state } = await arrange()
        const component = await plainComponent(admin, api)
        if (!component) {
          return
        }
        const created = await state({ component })
        await fields.write(api.admin, created['@id'], 1, { state: 'THEIRS', forVersion: 1 })

        const { status, data } = await refusal(write(admin, component, { html: '<p>Mine</p>', collaborationStates: { html: { state: 'MINE', htmlHash: 'mine', version: 1 } } }, 1))

        expect([status, data['@id'], data.html, versionOf(data), (await fields.resource(api.admin, component)).html, (await fields.state(api.admin, component, 'html'))?.state]).toEqual([412, component, '<p>Theirs</p>', 1, '<p>Theirs</p>', 'THEIRS'])
      })

      test('test_a_new_state_where_one_already_exists_refuses_the_whole_write', async () => {
        const { api, admin, fields, state } = await arrange()
        const component = await plainComponent(admin, api)
        if (!component) {
          return
        }
        await state({ component })

        const { status } = await refusal(write(admin, component, { html: '<p>Mine</p>', collaborationStates: { html: { state: 'MINE', htmlHash: 'mine' } } }, 1))

        expect([status, (await fields.resource(api.admin, component)).html, (await fields.state(api.admin, component, 'html'))?.state]).toEqual([412, '<p>Theirs</p>', 'AQID'])
      })

      test('test_a_state_version_for_a_state_that_no_longer_exists_refuses_the_whole_write', async () => {
        const { api, admin, fields } = await arrange()
        const component = await plainComponent(admin, api)
        if (!component) {
          return
        }

        const { status } = await refusal(write(admin, component, { html: '<p>Mine</p>', collaborationStates: { html: { state: 'MINE', htmlHash: 'mine', version: 1 } } }, 1))

        expect([status, (await fields.resource(api.admin, component)).html, await fields.state(api.admin, component, 'html')]).toEqual([412, '<p>Theirs</p>', undefined])
      })

      test('test_a_stale_component_if_match_refuses_the_whole_write_and_changes_neither', async () => {
        const { api, admin, fields, state } = await arrange()
        const component = await plainComponent(admin, api)
        if (!component) {
          return
        }
        await state({ component })
        await write(admin, component, { html: '<p>Changed</p>' }, 1)

        const { status, data } = await refusal(write(admin, component, { html: '<p>Mine</p>', collaborationStates: { html: { state: 'MINE', htmlHash: 'mine', version: 1 } } }, 1))

        expect([status, data.html, versionOf(data), (await fields.state(api.admin, component, 'html'))?.state]).toEqual([412, '<p>Changed</p>', 2, 'AQID'])
      })

      test('test_a_state_for_a_field_the_body_does_not_write_is_refused', async () => {
        const { api, admin, fields } = await arrange()
        const component = await plainComponent(admin, api)
        if (!component) {
          return
        }

        const { status, data } = await refusal(write(admin, component, { uiComponent: 'Wide', collaborationStates: { html: { state: 'AQID', htmlHash: 'before' } } }, 1))

        expect([status, data.violations[0].propertyPath, await fields.state(api.admin, component, 'html'), versionOf(await fields.resource(api.admin, component))]).toEqual([422, 'collaborationStates[html]', undefined, 1])
      })

      test('test_a_state_for_a_field_the_class_does_not_have_is_refused', async () => {
        const { api, admin, fields } = await arrange()
        const component = await plainComponent(admin, api)
        if (!component) {
          return
        }

        const { status, data } = await refusal(write(admin, component, { html: '<p>After</p>', missing: 'x', collaborationStates: { missing: { state: 'AQID', htmlHash: 'after' } } }, 1))

        expect([status, data.violations[0].propertyPath, await fields.state(api.admin, component, 'missing'), (await fields.resource(api.admin, component)).html]).toEqual([422, 'collaborationStates[missing]', undefined, '<p>Theirs</p>'])
      })

      test('test_a_state_without_its_state_or_hash_is_refused', async () => {
        const { api, admin, fields } = await arrange()
        const component = await plainComponent(admin, api)
        if (!component) {
          return
        }

        const { status, data } = await refusal(write(admin, component, { html: '<p>After</p>', collaborationStates: { html: { state: '' } } }, 1))

        expect([status, data.violations.map(({ propertyPath }: { propertyPath: string }) => propertyPath).sort(), await fields.state(api.admin, component, 'html')]).toEqual([422, ['collaborationStates[html].htmlHash', 'collaborationStates[html].state'], undefined])
      })

      test('test_a_write_whose_field_is_unchanged_records_the_unchanged_version', async () => {
        const { api, admin, fields } = await arrange()
        const component = await plainComponent(admin, api)
        if (!component) {
          return
        }

        const written = await write(admin, component, { html: '<p>Theirs</p>', collaborationStates: { html: { state: 'AQID', htmlHash: 'same' } } }, 1)

        expect([versionOf(written), (await fields.state(api.admin, component, 'html'))?.forVersion]).toEqual([1, 1])
      })

      test('test_collaboration_states_is_never_read_back, in the write\'s answer or a read', async () => {
        const { api, admin, fields, published } = await arrange()
        const component = await published()

        const written = await write(admin, component, { html: '<p>After</p>', collaborationStates: { html: { state: 'SECRETSTATE', htmlHash: 'after' } } }, 1)

        expect([JSON.stringify(written).includes('SECRETSTATE'), 'collaborationStates' in written, 'collaborationStates' in await fields.resource(api.admin, component)]).toEqual([false, false, false])
      })

      test('test_a_caller_who_may_not_write_the_component_writes_no_state', async () => {
        const { api, fields, published } = await arrange()
        if (!api.user) {
          return
        }
        const component = await published()

        const { status } = await refusal(write(api.fetchFor(api.user), component, { html: '<p>After</p>', collaborationStates: { html: { state: 'AQID', htmlHash: 'after' } } }, 1))

        expect([status, await fields.state(api.admin, component, 'html')]).toEqual([403, undefined])
      })

      test('test_the_first_edit_of_a_published_component_saves_the_state_on_the_new_draft', async () => {
        const { api, admin, fields, published, state } = await arrange()
        const live = await published()
        await state({ component: live })

        const written = await write(admin, live, { html: '<p>Draft text</p>', collaborationStates: { html: { state: 'DRAFT', htmlHash: 'draft' } } }, 1)

        const stored = await fields.state(api.admin, written['@id'], 'html')
        expect([written['@id'] === live, written.publishedResource, stored?.component, stored?.state, stored?.forVersion, (await fields.state(api.admin, live, 'html'))?.state]).toEqual([false, live, written['@id'], 'DRAFT', 1, 'AQID'])
      })

      test('the first edit of a published component with a state version is 412, as the new draft has no state yet', async () => {
        const { api, admin, fields, published, state } = await arrange()
        const live = await published()
        await state({ component: live })

        const { status } = await refusal(write(admin, live, { html: '<p>Draft text</p>', collaborationStates: { html: { state: 'DRAFT', htmlHash: 'draft', version: 1 } } }, 1))

        expect([status, (await fields.resource(api.admin, live))['@id']]).toEqual([412, live])
      })

      test('test_a_write_to_a_published_iri_with_a_draft_saves_the_state_on_the_draft', async () => {
        const { api, admin, fields, withDraft } = await arrange()
        const { live, draft } = await withDraft()

        const written = await write(admin, live, { html: '<p>Draft text</p>', collaborationStates: { html: { state: 'AQID', htmlHash: 'draft' } } })

        const stored = await fields.state(api.admin, draft, 'html')
        expect([written['@id'], stored?.component, stored?.forVersion, await fields.state(api.admin, live, 'html')]).toEqual([draft, draft, 2, undefined])
      })

      test('a write to the published version beside its draft, with published=true, saves the state on the published version', async () => {
        const { api, admin, fields, withDraft } = await arrange()
        const { live, draft } = await withDraft()

        const written = await admin(live, { method: 'PATCH', query: { published: 'true' }, headers: { ...MERGE, 'if-match': '"1"' }, body: { html: '<p>Live edited</p>', collaborationStates: { html: { state: 'LIVE', htmlHash: 'live' } } } })

        const stored = await fields.state(api.admin, live, 'html')
        expect([written['@id'], stored?.state, stored?.forVersion, await fields.state(api.admin, draft, 'html')]).toEqual([live, 'LIVE', 2, undefined])
      })
    })
  })
}

async function plainComponent(admin: Fetch, api: ContractApi) {
  return api.plainComponents ? (await admin(api.plainComponents, { method: 'POST', headers: JSON_LD, body: { html: '<p>Theirs</p>' } }))['@id'] as string : undefined
}
