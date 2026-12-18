import React from 'react'
import { MemoryRouter } from 'react-router'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NIMI_CONNECTION_REQUIRED_REASON_CODE } from '@nimiplatform/app-shell'
import apiClient, { daysApi, packingApi, placesApi, tripsApi } from '../../src/api/client'
import {
  ensureLocalWorkspace,
  flushLocalWorkspaceWrites,
  installLocalBackendAdapter,
  resetLocalBackendForTests,
} from '../../src/nimi/localBackend'
import {
  applyConciergePlanToTrip,
  parseConciergeOutput,
} from '../../src/nimi/itineraryParser'
import {
  attachNimiLifecycleListeners,
  CONCIERGE_SLOT_ID,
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

function createMockScope(streamImpl: () => Promise<AsyncIterable<unknown> & { cancel: () => Promise<void> }>) {
  const scopeController = new AbortController()
  return {
    scopeController,
    scope: {
      signal: scopeController.signal,
      viewKey: 'test-view',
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
    installLocalBackendAdapter(apiClient)
    await resetLocalBackendForTests()
    useConciergeStore.setState({ open: false, mode: 'itinerary' })
    useTripStore.getState().resetTrip()
    mockGetNimiShell.mockReturnValue(null)
  })

  it('seeds Kyoto & Osaka Autumn Trip locally and persists CRUD updates in Dexie', async () => {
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
    // "Compact folding umbrella" already existed in starter trip so only 1 new item added
    expect(applied.packingAdded).toBe(1)
    expect(applied.budgetAdded).toBe(2)

    const daysAfter = await daysApi.list(1)
    expect(daysAfter.days).toHaveLength(5)
    expect(daysAfter.days[4].title).toBe('Nara Deer Park & Kasuga Taisha')
    expect(daysAfter.days[4].assignments).toHaveLength(2)

    const packingAfter = await packingApi.list(1)
    expect(packingAfter.items.some((i: { name: string }) => i.name === 'Extra camera battery')).toBe(true)
  })

  it('stays passive on startup and preserves local trips on transient nimi:scope-change(scope: null)', async () => {
    const shell = document.createElement('nimi-shell')
    document.body.appendChild(shell)
    mockGetNimiShell.mockReturnValue(shell)

    const { unmount } = render(
      <MemoryRouter initialEntries={['/trips/1']}>
        <NimiConciergeTrigger />
        <NimiConciergeDrawer />
      </MemoryRouter>,
    )

    // Passive startup: zero requireNimiRuntime calls!
    expect(mockRequireNimiRuntime).not.toHaveBeenCalled()
    expect(screen.getByTestId('nimi-trek-ai-btn')).toHaveTextContent('AI Concierge')

    // Start an in-flight stream and then fire transient scope: null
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

    // Emit transient disconnect (scope: null, retained: true)
    shell.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: { scope: null, retained: true, reason: 'transient-disconnect' },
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

  it('handles connection-required quietly, streams output, supports cancel/error, and applies from drawer UI', async () => {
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

    // 2. Stream failure surfaces clean error alert
    const failedMock = createMockScope(async () => ({
      cancel: vi.fn().mockResolvedValue(undefined),
      async *[Symbol.asyncIterator]() {
        yield {
          type: 'failed',
          sequence: '1',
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

    // 3. Successful stream -> output -> Apply to Trip updates active TREK trip
    const payload = JSON.stringify({
      days: [
        {
          title: 'Kurama Mountain & Onsen',
          stops: [{ name: 'Kurama-dera Temple', time: '09:00', lat: 35.1183, lng: 135.7707, category: 'Sightseeing' }],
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

    const applyBtn = screen.getByTestId('nimi-trek-apply-btn')
    expect(applyBtn).not.toBeDisabled()
    fireEvent.click(applyBtn)

    await waitFor(() => {
      expect(useTripStore.getState().days).toHaveLength(5)
    })
    expect(useTripStore.getState().places.some((p) => p.name === 'Kurama-dera Temple')).toBe(true)
    expect(useTripStore.getState().packingItems.some((i) => i.name === 'Small onsen towel')).toBe(true)

    // 4. Verify explicit cancel button stops an active stream cleanly
    const cancelBtnSpy = vi.fn().mockResolvedValue(undefined)
    let releaseSlow: (() => void) | null = null
    const slowMock = createMockScope(async () => ({
      cancel: cancelBtnSpy,
      async *[Symbol.asyncIterator]() {
        yield { type: 'delta', text: 'Planning…', sequence: '1', traceId: 't-slow', itemIndex: 0 }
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
    })
  })

  it('detaches lifecycle listeners cleanly', () => {
    const detach = attachNimiLifecycleListeners()
    expect(typeof detach).toBe('function')
    detach()
  })
})
