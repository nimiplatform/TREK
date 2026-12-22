import React from 'react'
import { MemoryRouter } from 'react-router'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { http, HttpResponse } from 'msw'
import { server } from '../helpers/msw/server'
import { NIMI_CONNECTION_REQUIRED_REASON_CODE } from '@nimiplatform/app-shell'
import apiClient, {
  assignmentsApi,
  authApi,
  budgetApi,
  daysApi,
  packingApi,
  placesApi,
  tripsApi,
} from '../../src/api/client'
import {
  ensureLocalWorkspace,
  flushLocalWorkspaceWrites,
  installLocalBackendAdapter,
  reloadLocalWorkspaceFromPersistenceForTests,
  resetLocalBackendForTests,
} from '../../src/nimi/localBackend'
import {
  analyzePlanCompleteness,
  applyConciergePlanToTrip,
  parseConciergeOutput,
} from '../../src/nimi/itineraryParser'
import {
  attachNimiLifecycleListeners,
  CONCIERGE_SLOT_ID,
  getActiveNimiViewKey,
  isConciergeSlotReady,
  isNimiSessionRevoked,
  resetConciergeRuntimeForTests,
  resolveStableNimiViewKey,
  runConciergeStream,
} from '../../src/nimi/conciergeRuntime'
import NimiConciergeDrawer, { NimiConciergeTrigger } from '../../src/nimi/NimiConciergeDrawer'
import { useConciergeStore } from '../../src/nimi/conciergeStore'
import { useTripStore } from '../../src/store/tripStore'

const mockRequireNimiRuntime = vi.fn()
const mockGetNimiShell = vi.fn()

vi.mock('@nimiplatform/app-shell', async () => {
  const actual = await vi.importActual<typeof import('@nimiplatform/app-shell')>('@nimiplatform/app-shell')
  return {
    ...actual,
    requireNimiRuntime: (...args: unknown[]) => mockRequireNimiRuntime(...args),
    getNimiShell: (...args: unknown[]) => mockGetNimiShell(...args),
  }
})

function createMockScope(
  streamImpl: () => Promise<AsyncIterable<unknown> & { cancel: () => Promise<void> }>,
  viewKey = 'test-view',
) {
  const scopeController = new AbortController()
  return {
    scopeController,
    scope: {
      signal: scopeController.signal,
      viewKey,
      features: { modelSettings: true },
      client: {
        ai: {
          text: {
            streamTurn: vi.fn().mockImplementation(streamImpl),
          },
        },
      },
    },
  }
}

describe('TREK Nimi Local-First & AI Travel Concierge Adaptation', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    resetConciergeRuntimeForTests()
    useConciergeStore.getState().resetForTests()
    installLocalBackendAdapter(apiClient)
    await resetLocalBackendForTests()
    useTripStore.getState().resetTrip()
    mockGetNimiShell.mockReturnValue(null)
  })

  it('keeps TREK fetches local and passes host and external requests through unchanged', async () => {
    const context = '/api/runtime-access/browser/v1/context'
    server.use(
      http.get(context, () => new HttpResponse(null, { status: 401 })),
      http.get('/api/health-check', () => new HttpResponse(null, { status: 404 })),
      http.get('https://outside.example/api/health', () => HttpResponse.text('external')),
    )
    expect((await fetch(context)).status).toBe(401)
    expect((await fetch(new Request(new URL(context, location.href)))).status).toBe(401)
    expect((await fetch('/api/health-check')).status).toBe(404)
    expect(await (await fetch('https://outside.example/api/health')).text()).toBe('external')
    expect(await (await fetch(new URL('/api/health', location.href))).json()).toMatchObject({ mode: 'local-first' })
    expect(await (await fetch('/api/auth/ws-token', { method: 'POST' })).json()).toEqual({ token: null })
  })

  it('clears a timed visit when moved, even after editing the place and reloading, without changing another visit', async () => {
    await assignmentsApi.create(1, 12, { place_id: 102 })
    const store = useTripStore.getState()
    await store.refreshPlaces(1)
    await store.refreshDays(1)
    await store.setAssignmentTimes(1, 11, 202, { place_time: null, end_time: null })
    await store.reorderAssignments(1, 11, [202, 201, 203])
    const moved = {
      id: 202, order_index: 0, assignment_time: null, assignment_end_time: null,
      place: { place_time: null, end_time: null },
    }
    expect(useTripStore.getState().assignments['11'][0]).toMatchObject(moved)
    await store.updatePlace(1, 102, { name: 'Nishiki' })
    expect(useTripStore.getState().assignments['11'][0]).toMatchObject(moved)

    await reloadLocalWorkspaceFromPersistenceForTests()
    const { days } = await daysApi.list(1)
    expect(days[0].assignments[0]).toMatchObject(moved)
    expect(days[1].assignments[3].place).toMatchObject({ name: 'Nishiki', place_time: '12:00', end_time: '14:00' })
    expect((await placesApi.get(1, 102)).place.place_time).toBe('12:00')
    const ics = await (await fetch('/api/trips/1/export.ics')).text()
    expect(ics).toContain('DTSTART;VALUE=DATE:20261112\r\nDTEND;VALUE=DATE:20261113\r\nSUMMARY:Nishiki')
  })

  it('exports each KML pin in first-visit order followed by unscheduled places', async () => {
    await assignmentsApi.reorder(1, 11, [202, 201, 203])
    await assignmentsApi.create(1, 12, { place_id: 102 })
    await assignmentsApi.delete(1, 12, 204)
    const kml = await (await fetch('/api/trips/1/places/export.kml')).text()
    const doc = new DOMParser().parseFromString(kml, 'application/xml')
    const names = Array.from(doc.querySelectorAll('Placemark > name'), node => node.textContent)
    expect(names).toHaveLength(11)
    expect(names.slice(0, 2)).toEqual(['Nishiki Market', 'Kiyomizu-dera Temple'])
    expect(names[names.length - 1]).toBe('Arashiyama Bamboo Grove')
  })

  it('seeds Kyoto & Osaka Autumn Trip locally and persists CRUD updates in Dexie without login wall or geolocation', async () => {
    const getCurrentPosition = vi.fn()
    const watchPosition = vi.fn()
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition, watchPosition, clearWatch: vi.fn() },
    })

    // Guest-preview boots directly into a local workspace with zero login wall
    const me = await authApi.me()
    expect(me.user.username).toBe('Traveler')

    const workspace = await ensureLocalWorkspace()
    expect(workspace.trips).toHaveLength(1)
    expect(workspace.trips[0].title).toBe('Kyoto & Osaka Autumn Trip')
    expect(workspace.settings.start_page).toBe('active_trip')

    const activeRes = await tripsApi.active()
    expect(activeRes.trip?.id).toBe(1)
    expect(activeRes.trip?.title).toBe('Kyoto & Osaka Autumn Trip')

    const daysRes = await daysApi.list(1)
    expect(daysRes.days).toHaveLength(4)
    expect(daysRes.days[0].assignments?.length).toBeGreaterThanOrEqual(3)

    const placesRes = await placesApi.list(1)
    expect(placesRes.places.length).toBe(11)
    expect(placesRes.places[0].lat).toBeCloseTo(34.9949, 3)

    const createdPacking = await packingApi.create(1, { name: 'Pocket Wi-Fi', category: 'Tech', quantity: 1 })
    expect(createdPacking.item.name).toBe('Pocket Wi-Fi')

    await packingApi.update(1, createdPacking.item.id, { checked: true })
    await flushLocalWorkspaceWrites()

    const packingAfter = await packingApi.list(1)
    const saved = packingAfter.items.find((i: { name: string }) => i.name === 'Pocket Wi-Fi')
    expect(saved).toBeDefined()
    expect(saved.checked).toBe(1)

    // Zero browser geolocation permission prompts required
    expect(getCurrentPosition).not.toHaveBeenCalled()
    expect(watchPosition).not.toHaveBeenCalled()
  })

  it('preserves 2-day route planning, place reordering, budget editing, reopen persistence, and sample itinerary export without geolocation', async () => {
    const getCurrentPosition = vi.fn()
    const watchPosition = vi.fn()
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition, watchPosition, clearWatch: vi.fn() },
    })

    // 1. Create a fresh 2-day trip manually
    const createdTrip = await tripsApi.create({
      title: 'Weekend Hakone Loop',
      description: '2-day hot springs and lake cruise',
      start_date: '2026-12-05',
      end_date: '2026-12-06',
      currency: 'JPY',
      day_count: 2,
    } as never)
    const tripId = createdTrip.trip.id
    const initialDays = await daysApi.list(tripId)
    expect(initialDays.days).toHaveLength(2)
    const [day1, day2] = initialDays.days

    // Set route transport modes manually
    await daysApi.updateTransport(tripId, day1.id, 'transit')
    await daysApi.updateTransport(tripId, day2.id, 'walking')

    // 2. Add 3 places and assign them across the 2-day route
    const p1 = (await placesApi.create(tripId, { name: 'Hakone Open-Air Museum', lat: 35.2446, lng: 139.0513, category_id: 1, place_time: '09:30' } as never)).place
    const p2 = (await placesApi.create(tripId, { name: 'Owakudani Valley', lat: 35.2428, lng: 139.0192, category_id: 3, place_time: '12:00' } as never)).place
    const p3 = (await placesApi.create(tripId, { name: 'Lake Ashi Pier', lat: 35.2036, lng: 139.0260, category_id: 3, place_time: '10:00' } as never)).place

    const a1 = (await assignmentsApi.create(tripId, day1.id, { place_id: p1.id })).assignment
    const a2 = (await assignmentsApi.create(tripId, day1.id, { place_id: p2.id })).assignment
    const a3 = (await assignmentsApi.create(tripId, day2.id, { place_id: p3.id })).assignment

    // Reorder stops inside Day 1 (swap p2 before p1)
    await assignmentsApi.reorder(tripId, day1.id, [a2.id, a1.id])
    // Move a1 from Day 1 to Day 2 at index 0
    await assignmentsApi.move(tripId, a1.id, day2.id, 0)

    // 3. Budget editing: create, update price, toggle paid, reorder items, verify settlement
    const b1 = (await budgetApi.create(tripId, { name: 'Romancecar Tickets', category: 'transport', total_price: 4800, currency: 'JPY' } as never)).item
    const b2 = (await budgetApi.create(tripId, { name: 'Ryokan Stay', category: 'accommodation', total_price: 26000, currency: 'JPY' } as never)).item
    await budgetApi.update(tripId, b1.id, { total_price: 5200, note: 'Updated round-trip fare' } as never)
    await budgetApi.togglePaid(tripId, b2.id, 1, false)
    await budgetApi.reorderItems(tripId, [b2.id, b1.id])

    // 4. Edit sample itinerary (#1) and verify reopen persistence
    await tripsApi.update(1, { title: 'Kyoto & Osaka Autumn Trip (Edited)' })
    await budgetApi.update(1, 603, { total_price: 16500 } as never)

    // Simulate closing and reopening the app: clear in-memory cache and rehydrate from IndexedDB/localStorage
    await flushLocalWorkspaceWrites()
    await reloadLocalWorkspaceFromPersistenceForTests()

    const reloadedDays = (await daysApi.list(tripId)).days
    expect(reloadedDays).toHaveLength(2)
    expect(reloadedDays[0].default_transport_mode).toBe('transit')
    expect(reloadedDays[1].default_transport_mode).toBe('walking')
    expect(reloadedDays[0].assignments.map((a: { id: number }) => a.id)).toEqual([a2.id])
    expect(reloadedDays[1].assignments.map((a: { id: number }) => a.id)).toEqual([a1.id, a3.id])

    const reloadedBudget = (await budgetApi.list(tripId)).items
    expect(reloadedBudget.map((b: { id: number }) => b.id)).toEqual([b2.id, b1.id])
    expect(reloadedBudget[0].members[0].paid).toBe(0)
    expect(reloadedBudget[1].total_price).toBe(5200)

    const settlement = await budgetApi.settlement(tripId, 'JPY')
    expect(settlement.total).toBe(31200)

    const reloadedSample = await tripsApi.get(1)
    expect(reloadedSample.trip.title).toBe('Kyoto & Osaka Autumn Trip (Edited)')
    const sampleBudget = (await budgetApi.list(1)).items
    expect(sampleBudget.find((b: { id: number }) => b.id === 603)?.total_price).toBe(16500)

    // 5. Real sample itinerary export (.ics, .gpx, .kml) reflecting edits
    const icsRes = await fetch('/api/trips/1/export.ics')
    expect(icsRes.ok).toBe(true)
    expect(icsRes.headers.get('content-type')).toContain('text/calendar')
    const icsText = await icsRes.text()
    expect(icsText).toContain('BEGIN:VCALENDAR')
    expect(icsText).toContain('X-WR-CALNAME:Kyoto & Osaka Autumn Trip (Edited)')
    expect(icsText).toContain('SUMMARY:Kiyomizu-dera Temple')
    expect(icsText).toContain('END:VCALENDAR')

    const gpxAllRes = await fetch('/api/trips/1/places/export.gpx')
    expect(gpxAllRes.ok).toBe(true)
    expect(gpxAllRes.headers.get('content-type')).toContain('application/gpx+xml')
    const gpxAllText = await gpxAllRes.text()
    expect(gpxAllText).toContain('<gpx version="1.1"')
    expect(gpxAllText).toContain('<wpt lat="34.9949" lon="135.785">')
    expect(gpxAllText).toContain('<rte>')

    const gpxPlacesOnly = await (await fetch('/api/trips/1/places/export.gpx?dayRoutes=false')).text()
    expect(gpxPlacesOnly).toContain('<wpt ')
    expect(gpxPlacesOnly).not.toContain('<rte>')

    const kmlRes = await fetch('/api/trips/1/places/export.kml')
    expect(kmlRes.ok).toBe(true)
    expect(kmlRes.headers.get('content-type')).toContain('application/vnd.google-earth.kml+xml')
    const kmlText = await kmlRes.text()
    expect(kmlText).toContain('<kml xmlns="http://www.opengis.net/kml/2.2">')
    expect(kmlText).toContain('<Placemark>')
    expect(kmlText).toContain('135.785,34.9949,0')

    // Empty trip export returns 404 (not corrupt JSON)
    const emptyTrip = await tripsApi.create({ title: 'Blank Draft', day_count: 1 } as never)
    const emptyGpxRes = await fetch(`/api/trips/${emptyTrip.trip.id}/places/export.gpx`)
    expect(emptyGpxRes.status).toBe(404)

    expect(getCurrentPosition).not.toHaveBeenCalled()
    expect(watchPosition).not.toHaveBeenCalled()
  })

  it('parses structured JSON and Markdown fallback itineraries cleanly', () => {
    const jsonPlan = parseConciergeOutput(`Here is your Kyoto addition:
\`\`\`json
{
  "title": "Hidden Kyoto & Uji",
  "currency": "JPY",
  "days": [
    {
      "title": "Philosopher's Path & Nanzen-ji",
      "notes": "Peaceful morning canal walk",
      "stops": [
        {
          "name": "Nanzen-ji Temple",
          "time": "08:30",
          "endTime": "10:00",
          "lat": 35.0112,
          "lng": 135.7936,
          "category": "Sightseeing",
          "estimatedCost": 600
        },
        {
          "name": "Arabica Higashiyama Coffee",
          "time": "10:30",
          "category": "Food & Drink",
          "estimatedCost": 800
        }
      ]
    }
  ],
  "packingItems": [
    { "name": "Portable coffee tumbler", "category": "Essentials", "quantity": 1 }
  ],
  "tips": ["Arrive before 9 AM for quiet temple courtyards"]
}
\`\`\``)

    expect(jsonPlan.days).toHaveLength(1)
    expect(jsonPlan.days[0].stops).toHaveLength(2)
    expect(jsonPlan.days[0].stops[0].lat).toBeCloseTo(35.0112, 4)
    expect(jsonPlan.packingItems).toHaveLength(1)
    expect(jsonPlan.tips).toHaveLength(1)

    const mdPlan = parseConciergeOutput(`### Day 1: Hidden Backstreets
- 09:00-10:30 Eikando Zenrin-ji — Autumn maples and hilltop pagoda
- 12:00 Gion Duck Noodles — Rich Kyoto-style ramen

## Packing List
- Clothing: Warm wool socks
- Rain poncho

## Local Tips
- Carry small yen coins for temple lockers`)

    expect(mdPlan.days).toHaveLength(1)
    expect(mdPlan.days[0].stops).toHaveLength(2)
    expect(mdPlan.days[0].stops[0].time).toBe('09:00')
    expect(mdPlan.days[0].stops[0].endTime).toBe('10:30')
    expect(mdPlan.packingItems).toHaveLength(2)
    expect(mdPlan.packingItems[0].category).toBe('Clothing')
    expect(mdPlan.tips).toHaveLength(1)

    const report = analyzePlanCompleteness('```json\n{"days":[{"title":"Day 1"', parseConciergeOutput('```json\n{"days":[{"title":"Day 1"'), 'itinerary', 'interrupted')
    expect(report.isIncomplete).toBe(true)
    expect(report.hasTruncatedJson).toBe(true)
    expect(report.incompleteSections.some((s) => /JSON/i.test(s))).toBe(true)
    expect(report.incompleteSections.some((s) => /route/i.test(s))).toBe(true)
  })

  it('applies parsed plan directly into the active TREK trip with deduplicated packing items', async () => {
    const tripRes = await tripsApi.get(1)
    const daysBefore = await daysApi.list(1)
    const packingBefore = await packingApi.list(1)

    const plan = parseConciergeOutput(`\`\`\`json
{
  "days": [
    {
      "title": "Nara Deer Park & Kasuga Taisha",
      "notes": "45-minute Kintetsu express from Kyoto",
      "stops": [
        { "name": "Todai-ji Temple", "time": "09:30", "endTime": "11:00", "lat": 34.6890, "lng": 135.8398, "category": "Sightseeing", "estimatedCost": 800 },
        { "name": "Nakatanidou Mochi", "time": "12:00", "category": "Food & Drink", "estimatedCost": 400 }
      ]
    }
  ],
  "packingItems": [
    { "name": "Compact folding umbrella", "category": "Essentials", "quantity": 1 },
    { "name": "Extra camera battery", "category": "Tech", "quantity": 2 }
  ],
  "tips": ["Feed deer early morning before crowds"]
}
\`\`\``)

    const applied = await applyConciergePlanToTrip(plan, {
      activeTrip: tripRes.trip,
      existingDays: daysBefore.days,
      existingPackingNames: packingBefore.items.map((i: { name: string }) => i.name),
    })

    expect(applied.tripId).toBe(1)
    expect(applied.createdTrip).toBe(false)
    expect(applied.daysAdded).toBe(1)
    expect(applied.placesAdded).toBe(2)
    expect(applied.assignmentsAdded).toBe(2)
    expect(applied.packingAdded).toBe(1)
    expect(applied.budgetAdded).toBe(2)

    const daysAfter = await daysApi.list(1)
    expect(daysAfter.days).toHaveLength(5)
    expect(daysAfter.days[4].title).toBe('Nara Deer Park & Kasuga Taisha')
    expect(daysAfter.days[4].assignments).toHaveLength(2)

    const packingAfter = await packingApi.list(1)
    expect(packingAfter.items.some((i: { name: string }) => i.name === 'Extra camera battery')).toBe(true)
  })

  it('stays passive on startup, uses isNimiSlotReady passively, and preserves local trips on transient disconnect', async () => {
    const shell = document.createElement('nimi-shell') as HTMLElement & {
      getSlotState?: (slotId: string) => unknown
      snapshot?: unknown
    }
    shell.getSlotState = vi.fn().mockReturnValue({
      slotId: CONCIERGE_SLOT_ID,
      capabilityContract: 'text.generate',
      label: 'Travel Concierge',
      modelName: 'qwen',
      source: 'local',
      posture: 'ready',
      ready: true,
    })
    document.body.appendChild(shell)
    mockGetNimiShell.mockReturnValue(shell)

    const { unmount } = render(
      <MemoryRouter initialEntries={['/trips/1']}>
        <NimiConciergeTrigger />
        <NimiConciergeDrawer />
      </MemoryRouter>,
    )

    // Passive startup: zero requireNimiRuntime calls, clean trigger with no status badge
    expect(mockRequireNimiRuntime).not.toHaveBeenCalled()
    expect(screen.getByTestId('nimi-trek-ai-btn')).toHaveTextContent('AI Concierge')
    expect(isConciergeSlotReady()).toBe(true)
    expect(mockRequireNimiRuntime).not.toHaveBeenCalled()

    // Start an in-flight stream and then fire transient scope: null (retained: true)
    const cancelSpy = vi.fn().mockResolvedValue(undefined)
    let releaseStream: (() => void) | null = null
    const { scope } = createMockScope(async () => ({
      cancel: cancelSpy,
      async *[Symbol.asyncIterator]() {
        yield { type: 'delta', text: 'Day 1: ', sequence: '1', traceId: 't1', itemIndex: 0 }
        await new Promise<void>((resolve) => {
          releaseStream = resolve
        })
      },
    }))
    mockRequireNimiRuntime.mockResolvedValue({ ok: true, scope })

    const runPromise = runConciergeStream({
      prompt: 'Add a Kyoto evening walk',
      mode: 'itinerary',
    })

    await waitFor(() => {
      expect(mockRequireNimiRuntime).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'ai',
          slotId: CONCIERGE_SLOT_ID,
        }),
      )
    })

    shell.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: { scope: null, viewKey: 'acct-a-stable', retained: true, reason: 'transient-disconnect' },
      }),
    )
    releaseStream?.()

    const outcome = await runPromise
    expect(outcome.status).toBe('cancelled')
    expect(cancelSpy).toHaveBeenCalled()

    // Local TREK data in Dexie MUST remain completely intact!
    const tripsAfter = await tripsApi.list()
    expect(tripsAfter.trips).toHaveLength(1)
    expect(tripsAfter.trips[0].title).toBe('Kyoto & Osaka Autumn Trip')
    const daysAfter = await daysApi.list(1)
    expect(daysAfter.days).toHaveLength(4)

    unmount()
    shell.remove()
  })

  it('honors 0.27 distinct viewKey domains (identity-1, web-1-1, connection-1 -> connection-2), Desktop view:null consistency, Shell revocation, and nimi:state-change-only explicit signed-out', async () => {
    const shell = document.createElement('nimi-shell') as HTMLElement & {
      snapshot?: Record<string, unknown>
      scope?: Record<string, unknown> | null
    }
    const scopeConn1 = createMockScope(async () => ({ cancel: vi.fn(), async *[Symbol.asyncIterator]() {} }), 'connection-1').scope
    const scopeConn2 = createMockScope(async () => ({ cancel: vi.fn(), async *[Symbol.asyncIterator]() {} }), 'connection-2').scope
    const scopeConn3 = createMockScope(async () => ({ cancel: vi.fn(), async *[Symbol.asyncIterator]() {} }), 'connection-3').scope

    // Hosted Web snapshot with realistic distinct 0.27.0 keys:
    // identity.viewKey = 'identity-1', view.viewKey = 'web-1-1', scope.viewKey = 'connection-1'
    shell.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-in', user: { displayName: 'Alice' }, viewKey: 'identity-1', signal: new AbortController().signal },
      runtime: { status: 'connected', scope: scopeConn1 },
      busy: 'none',
      issue: null,
      revoked: false,
      view: { viewKey: 'web-1-1', scope: scopeConn1 },
    }
    shell.scope = scopeConn1
    document.body.appendChild(shell)
    mockGetNimiShell.mockReturnValue(shell)

    // Unified resolveStableNimiViewKey: detail.viewKey ?? snapshot?.view?.viewKey ?? scope?.viewKey ?? null
    expect(resolveStableNimiViewKey(shell as never, { scope: scopeConn1 as never })).toBe('web-1-1')
    expect(
      resolveStableNimiViewKey(shell as never, {
        viewKey: 'web-1-1',
        scope: scopeConn1 as never,
      }),
    ).toBe('web-1-1')

    const { unmount } = render(
      <MemoryRouter initialEntries={['/trips/1']}>
        <NimiConciergeTrigger />
        <NimiConciergeDrawer />
      </MemoryRouter>,
    )

    fireEvent.click(screen.getByTestId('nimi-trek-ai-btn'))
    fireEvent.change(screen.getByTestId('nimi-trek-prompt'), {
      target: { value: 'Alice private Kyoto tea draft' },
    })
    expect(getActiveNimiViewKey()).toBe('web-1-1')

    // 1. Same-account transient disconnect (retained: true) + reconnect with connection-1 -> connection-2
    //    MUST preserve Alice's prompt across BOTH nimi:scope-change and same-tick nimi:state-change!
    shell.snapshot = {
      ...shell.snapshot,
      runtime: { status: 'recovering' },
      view: { viewKey: 'web-1-1', scope: null },
    }
    shell.scope = null
    shell.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: { scope: null, viewKey: 'web-1-1', retained: true, reason: 'transient-disconnect' },
      }),
    )
    shell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: shell.snapshot } }))
    expect(screen.getByTestId('nimi-trek-prompt')).toHaveValue('Alice private Kyoto tea draft')

    shell.snapshot = {
      ...shell.snapshot,
      runtime: { status: 'connected', scope: scopeConn2 },
      view: { viewKey: 'web-1-1', scope: scopeConn2 },
    }
    shell.scope = scopeConn2
    shell.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: { scope: scopeConn2, viewKey: 'web-1-1', retained: true, reason: 'connected' },
      }),
    )
    shell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: shell.snapshot } }))
    expect(getActiveNimiViewKey()).toBe('web-1-1')
    expect(screen.getByTestId('nimi-trek-prompt')).toHaveValue('Alice private Kyoto tea draft')

    // 2. Cross-account viewKey switch (web-1-1 -> web-2-1, identity-1 -> identity-2) MUST clear Alice's private draft!
    shell.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-in', user: { displayName: 'Bob' }, viewKey: 'identity-2', signal: new AbortController().signal },
      runtime: { status: 'connected', scope: scopeConn3 },
      busy: 'none',
      issue: null,
      revoked: false,
      view: { viewKey: 'web-2-1', scope: scopeConn3 },
    }
    shell.scope = scopeConn3
    shell.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: { scope: scopeConn3, viewKey: 'web-2-1', retained: false, reason: 'connected' },
      }),
    )
    shell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: shell.snapshot } }))
    await waitFor(() => {
      expect(screen.getByTestId('nimi-trek-prompt')).toHaveValue('')
    })
    expect(getActiveNimiViewKey()).toBe('web-2-1')

    // 3. manual-disconnect followed by nimi:state-change-ONLY explicit signed-out (NO nimi:scope-change emitted!)
    shell.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-in', user: { displayName: 'Bob' }, viewKey: 'identity-2', signal: new AbortController().signal },
      runtime: { status: 'disconnected', reason: 'manual-disconnect' },
      busy: 'none',
      issue: null,
      revoked: false,
      view: null,
    }
    shell.scope = null
    shell.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: { scope: null, viewKey: null, retained: false, reason: 'manual-disconnect' },
      }),
    )
    shell.dispatchEvent(new CustomEvent('nimi:disconnected', { detail: { manual: true, retained: false } }))
    shell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: shell.snapshot } }))

    fireEvent.change(screen.getByTestId('nimi-trek-prompt'), {
      target: { value: 'Bob post-manual-disconnect draft' },
    })
    expect(screen.getByTestId('nimi-trek-prompt')).toHaveValue('Bob post-manual-disconnect draft')

    // Explicit signed-out fires ONLY nimi:state-change (scope & viewKey were already null)
    shell.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected', reason: 'signed-out' },
      busy: 'none',
      issue: null,
      revoked: false,
      view: null,
    }
    shell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: shell.snapshot } }))
    await waitFor(() => {
      expect(screen.getByTestId('nimi-trek-prompt')).toHaveValue('')
    })
    expect(getActiveNimiViewKey()).toBeNull()

    // 4. Shell revocation + revoked checked BEFORE signed-out;
    //    followed by nimi:state-change-ONLY explicit signed-out clearing revocation latch & banner!

    for (const code of ['SHELL_ACCESS_REVOKED']) {
      fireEvent.change(screen.getByTestId('nimi-trek-prompt'), {
        target: { value: `Draft before ${code}` },
      })
      shell.snapshot = {
        webView: null,
        pendingRevocation: false,
        identity: { status: 'signed-out' },
        runtime: { status: 'disconnected', reason: 'signed-out' },
        busy: 'none',
        issue: { area: 'runtime', message: `Revoked: ${code}`, reasonCode: code },
        revoked: true,
        view: null,
      }
      shell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: shell.snapshot } }))
      await waitFor(() => {
        expect(isNimiSessionRevoked()).toBe(true)
        expect(useConciergeStore.getState().revokedReasonCode).toBe(code)
        expect(screen.getByTestId('nimi-trek-revoked-notice')).toBeInTheDocument()
        expect(screen.getByTestId('nimi-trek-prompt')).toHaveValue('')
      })

      // Intermediate revoked=true snapshot during sign-out keeps revocation latched
      shell.snapshot = {
        webView: null,
        pendingRevocation: false,
        identity: { status: 'signed-out' },
        runtime: { status: 'disconnected', reason: 'signed-out' },
        busy: 'sign-out',
        issue: null,
        revoked: true,
        view: null,
      }
      shell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: shell.snapshot } }))
      expect(isNimiSessionRevoked()).toBe(true)

      // Final nimi:state-change-ONLY explicit signed-out clears revocation latch & banner
      shell.snapshot = {
        webView: null,
        pendingRevocation: false,
        identity: { status: 'signed-out' },
        runtime: { status: 'disconnected', reason: 'signed-out' },
        busy: 'none',
        issue: null,
        revoked: false,
        view: null,
      }
      shell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: shell.snapshot } }))
      await waitFor(() => {
        expect(isNimiSessionRevoked()).toBe(false)
        expect(screen.queryByTestId('nimi-trek-revoked-notice')).toBeNull()
      })
    }

    // 5. Unexpected sign-out (nimi:revoked + same-tick nimi:state-change WITHOUT runtime.reason:'signed-out')
    //    MUST keep revocation latched until explicit signed-out arrives via nimi:state-change!
    shell.dispatchEvent(new CustomEvent('nimi:revoked', { detail: {} }))
    shell.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' },
      busy: 'none',
      issue: null,
      revoked: false,
      view: null,
    }
    shell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: shell.snapshot } }))
    expect(isNimiSessionRevoked()).toBe(true)

    shell.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected', reason: 'signed-out' },
      busy: 'none',
      issue: null,
      revoked: false,
      view: null,
    }
    shell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: shell.snapshot } }))
    await waitFor(() => {
      expect(isNimiSessionRevoked()).toBe(false)
    })

    // Pure guest who cancels sign-in before ever signing in keeps their unsent prompt intact
    fireEvent.change(screen.getByTestId('nimi-trek-prompt'), {
      target: { value: 'Guest unsent Hakone draft' },
    })
    shell.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' },
      busy: 'none',
      issue: null,
      revoked: false,
      view: null,
    }
    shell.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: shell.snapshot } }))
    expect(screen.getByTestId('nimi-trek-prompt')).toHaveValue('Guest unsent Hakone draft')

    // Local guest trips stay untouched throughout sign-out / revocation / account switch
    const tripsAfter = await tripsApi.list()
    expect(tripsAfter.trips).toHaveLength(1)

    unmount()
    shell.remove()
  })

  it('keeps Desktop (scope-backed view) viewKey consistent across nimi:scope-change and same-tick nimi:state-change without spurious clears', async () => {
    const shell = document.createElement('nimi-shell') as HTMLElement & {
      snapshot?: Record<string, unknown>
      scope?: Record<string, unknown> | null
    }
    const desktopConn1 = createMockScope(async () => ({ cancel: vi.fn(), async *[Symbol.asyncIterator]() {} }), 'connection-1').scope

    // Desktop managed-web snapshot: view is null, identity.viewKey is 'identity-1', scope.viewKey is 'connection-1'
    shell.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-in', user: { displayName: 'Desktop User' }, viewKey: 'identity-1', signal: new AbortController().signal },
      runtime: { status: 'connected', scope: desktopConn1 },
      busy: 'none',
      issue: null,
      revoked: false,
      view: { viewKey: desktopConn1.viewKey, scope: desktopConn1 },
    }
    shell.scope = desktopConn1
    document.body.appendChild(shell)
    mockGetNimiShell.mockReturnValue(shell)

    // NEVER falls back to identity.viewKey ('identity-1'); resolves 'connection-1' identically from both event shapes!
    expect(resolveStableNimiViewKey(shell as never, { viewKey: 'connection-1', scope: desktopConn1 as never })).toBe('connection-1')
    expect(resolveStableNimiViewKey(shell as never, { snapshot: shell.snapshot as never })).toBe('connection-1')

    const { unmount } = render(
      <MemoryRouter initialEntries={['/trips/1']}>
        <NimiConciergeTrigger />
        <NimiConciergeDrawer />
      </MemoryRouter>,
    )

    fireEvent.click(screen.getByTestId('nimi-trek-ai-btn'))
    fireEvent.change(screen.getByTestId('nimi-trek-prompt'), {
      target: { value: 'Desktop 2-day Hakone draft' },
    })

    // Simulate Desktop nimi:scope-change followed immediately on the same tick by nimi:state-change
    shell.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: { scope: desktopConn1, viewKey: 'connection-1', retained: false, reason: 'connected' },
      }),
    )
    shell.dispatchEvent(
      new CustomEvent('nimi:state-change', {
        detail: { snapshot: shell.snapshot },
      }),
    )

    // Draft MUST survive untouched (no false cross-account wipe between connection-1 and identity-1)
    expect(getActiveNimiViewKey()).toBe('connection-1')
    expect(screen.getByTestId('nimi-trek-prompt')).toHaveValue('Desktop 2-day Hakone draft')

    unmount()
    shell.remove()
  })

  it('handles connection-required quietly, marks incomplete sections honestly on cancel/failure, never fakes a template, and applies complete plans', async () => {
    await useTripStore.getState().loadTrip(1)

    render(
      <MemoryRouter initialEntries={['/trips/1']}>
        <NimiConciergeTrigger />
        <NimiConciergeDrawer />
      </MemoryRouter>,
    )

    fireEvent.click(screen.getByTestId('nimi-trek-ai-btn'))

    // Model pill mounted inside drawer header, button copy remains natural
    const pill = document.querySelector('nimi-model-pill[slot-id="concierge"]')
    expect(pill).not.toBeNull()
    expect(screen.getByTestId('nimi-trek-run-btn')).toHaveTextContent('Generate')

    // 1. connection-required returns quietly without redundant error alert
    mockRequireNimiRuntime.mockResolvedValueOnce({
      ok: false,
      reason: 'disconnected',
      reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
      prompted: true,
      slotId: CONCIERGE_SLOT_ID,
    })

    fireEvent.change(screen.getByTestId('nimi-trek-prompt'), {
      target: { value: '1 day Uji tea itinerary' },
    })
    fireEvent.click(screen.getByTestId('nimi-trek-run-btn'))

    await waitFor(() => {
      expect(mockRequireNimiRuntime).toHaveBeenCalledTimes(1)
    })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByTestId('nimi-trek-run-btn')).toHaveTextContent('Generate')

    // 2. Stream failure surfaces clean error alert AND honest incomplete-section markers (Apply stays disabled)
    const failedMock = createMockScope(async () => ({
      cancel: vi.fn().mockResolvedValue(undefined),
      async *[Symbol.asyncIterator]() {
        yield { type: 'delta', text: '```json\n{"days":[{"title":"Partial Day"', sequence: '1', traceId: 't-err', itemIndex: 0 }
        yield {
          type: 'failed',
          sequence: '2',
          traceId: 't-err',
          reasonCode: 'MODEL_UNAVAILABLE',
          actionHint: 'Selected model is currently unavailable.',
        }
      },
    }))
    mockRequireNimiRuntime.mockResolvedValueOnce({ ok: true, scope: failedMock.scope })

    fireEvent.click(screen.getByTestId('nimi-trek-run-btn'))
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Selected model is currently unavailable.')
    })
    expect(screen.getByTestId('nimi-trek-incomplete-banner')).toHaveTextContent('Plan incomplete')
    expect(screen.getByTestId('nimi-trek-incomplete-sections')).toHaveTextContent('Incomplete:')
    expect(screen.getByTestId('nimi-trek-apply-btn')).toBeDisabled()
    // Existing trip days were NOT altered or replaced by a fake template
    expect(useTripStore.getState().days).toHaveLength(4)

    // 3. Explicit cancel button stops an active stream cleanly and marks incomplete sections honestly
    const cancelBtnSpy = vi.fn().mockResolvedValue(undefined)
    let releaseSlow: (() => void) | null = null
    const slowMock = createMockScope(async () => ({
      cancel: cancelBtnSpy,
      async *[Symbol.asyncIterator]() {
        yield { type: 'delta', text: '### Day 1: Partial draft\n- 09:00 Tea house', sequence: '1', traceId: 't-slow', itemIndex: 0 }
        await new Promise<void>((resolve) => {
          releaseSlow = resolve
        })
      },
    }))
    mockRequireNimiRuntime.mockResolvedValueOnce({ ok: true, scope: slowMock.scope })

    fireEvent.click(screen.getByTestId('nimi-trek-run-btn'))
    const cancelBtn = await screen.findByTestId('nimi-trek-cancel-btn')
    fireEvent.click(cancelBtn)
    releaseSlow?.()

    await waitFor(() => {
      expect(cancelBtnSpy).toHaveBeenCalled()
      expect(screen.getByTestId('nimi-trek-incomplete-banner')).toHaveTextContent('Plan incomplete — generation interrupted')
    })
    expect(screen.getByTestId('nimi-trek-incomplete-sections')).toHaveTextContent('Budget estimates')
    expect(screen.getByTestId('nimi-trek-apply-btn')).toBeDisabled()
    expect(useTripStore.getState().days).toHaveLength(4)

    // 3b. Premature mid-stream EOF (stream drops without a `completed` event) MUST mark incomplete and NEVER fake success!
    const droppedMock = createMockScope(async () => ({
      cancel: vi.fn().mockResolvedValue(undefined),
      async *[Symbol.asyncIterator]() {
        yield { type: 'delta', text: '### Day 1: Uji\n- 09:00 Byodoin Temple', sequence: '1', traceId: 't-eof', itemIndex: 0 }
        // Stream ends prematurely with NO `completed` event
      },
    }))
    mockRequireNimiRuntime.mockResolvedValueOnce({ ok: true, scope: droppedMock.scope })

    fireEvent.click(screen.getByTestId('nimi-trek-run-btn'))
    await waitFor(() => {
      expect(screen.getByTestId('nimi-trek-incomplete-banner')).toHaveTextContent('Plan incomplete — generation interrupted')
    })
    expect(screen.getByTestId('nimi-trek-incomplete-banner')).toHaveTextContent('No placeholder template was inserted')
    expect(screen.getByTestId('nimi-trek-apply-btn')).toBeDisabled()
    expect(useTripStore.getState().days).toHaveLength(4)

    // 3c. Truncated completion (`finishReason: 'length'`) MUST also mark incomplete and NEVER allow applying partial output!
    const truncatedMock = createMockScope(async () => ({
      cancel: vi.fn().mockResolvedValue(undefined),
      async *[Symbol.asyncIterator]() {
        yield { type: 'delta', text: '```json\n{"days":[{"title":"Day 1","stops":[{"name":"Stop 1"}]}]}```', sequence: '1', traceId: 't-len', itemIndex: 0 }
        yield { type: 'completed', sequence: '2', traceId: 't-len', finishReason: 'length' }
      },
    }))
    mockRequireNimiRuntime.mockResolvedValueOnce({ ok: true, scope: truncatedMock.scope })

    fireEvent.click(screen.getByTestId('nimi-trek-run-btn'))
    await waitFor(() => {
      expect(screen.getByTestId('nimi-trek-incomplete-banner')).toHaveTextContent('Plan incomplete — generation interrupted')
    })
    expect(screen.getByTestId('nimi-trek-apply-btn')).toBeDisabled()
    expect(useTripStore.getState().days).toHaveLength(4)

    // 4. Successful complete stream -> output -> Apply to Trip updates active TREK trip
    const payload = JSON.stringify({
      days: [
        {
          title: 'Kurama Mountain & Onsen',
          stops: [{ name: 'Kurama-dera Temple', time: '09:00', lat: 35.1183, lng: 135.7707, category: 'Sightseeing', estimatedCost: 500 }],
        },
      ],
      packingItems: [{ name: 'Small onsen towel', category: 'Essentials', quantity: 1 }],
      tips: ['Take the Eizan scenic train'],
    })

    const okMock = createMockScope(async () => ({
      cancel: vi.fn().mockResolvedValue(undefined),
      async *[Symbol.asyncIterator]() {
        yield { type: 'delta', text: '```json\n', sequence: '1', traceId: 't-ok', itemIndex: 0 }
        yield { type: 'delta', text: payload, sequence: '2', traceId: 't-ok', itemIndex: 0 }
        yield { type: 'delta', text: '\n```', sequence: '3', traceId: 't-ok', itemIndex: 0 }
        yield { type: 'completed', sequence: '4', traceId: 't-ok', finishReason: 'stop' }
      },
    }))
    mockRequireNimiRuntime.mockResolvedValueOnce({ ok: true, scope: okMock.scope })

    fireEvent.click(screen.getByTestId('nimi-trek-run-btn'))
    await waitFor(() => {
      expect(screen.getByTestId('nimi-trek-output')).toHaveTextContent('Kurama-dera Temple')
    })
    expect(screen.queryByTestId('nimi-trek-incomplete-banner')).toBeNull()

    const applyBtn = screen.getByTestId('nimi-trek-apply-btn')
    expect(applyBtn).not.toBeDisabled()
    fireEvent.click(applyBtn)

    await waitFor(() => {
      expect(useTripStore.getState().days).toHaveLength(5)
    })
    expect(useTripStore.getState().places.some((p) => p.name === 'Kurama-dera Temple')).toBe(true)
    expect(useTripStore.getState().packingItems.some((i) => i.name === 'Small onsen towel')).toBe(true)
  })

  it('detaches lifecycle listeners cleanly', () => {
    const detach = attachNimiLifecycleListeners()
    expect(typeof detach).toBe('function')
    detach()
  })
})
