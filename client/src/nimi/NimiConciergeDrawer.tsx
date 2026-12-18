import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useMatch, useNavigate } from 'react-router'
import { Sparkles, X, Check, Loader2, Square, Compass, Luggage } from 'lucide-react'
import { useTripStore } from '../store/tripStore'
import { useConciergeStore } from './conciergeStore'
import {
  attachNimiLifecycleListeners,
  CONCIERGE_SLOT_ID,
  runConciergeStream,
  type ConciergeMode,
  type ConciergeTripContext,
} from './conciergeRuntime'
import {
  applyConciergePlanToTrip,
  hasApplicablePlanContent,
  parseConciergeOutput,
  type ApplyPlanResult,
} from './itineraryParser'

const ITINERARY_PRESETS = [
  '2 extra days of hidden Kyoto temples, coffee roasters & ramen bars, moderate budget',
  '3-day Tokyo foodie & design neighborhood itinerary in autumn',
  '2-day Nara & Uji day trips with tea houses and temple walks',
]

const PACKING_PRESETS = [
  'Smart autumn packing checklist and local transit & temple etiquette tips for this trip',
  'Rain-ready lightweight carry-on packing list for 4 days of walking and street food',
]

/**
 * Clean, non-intrusive trigger placed in TREK's native Navbar / MobileTopBar.
 * Never displays connection status badges or rewrites label based on Nimi state.
 */
export function NimiConciergeTrigger({
  compact = false,
  testId = 'nimi-trek-ai-btn',
}: {
  compact?: boolean
  testId?: string
}): React.ReactElement {
  const open = useConciergeStore((s) => s.open)
  const toggle = useConciergeStore((s) => s.toggle)

  return (
    <button
      type="button"
      data-testid={testId}
      onClick={toggle}
      aria-label="AI Concierge"
      aria-expanded={open}
      className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 h-8 text-xs font-semibold transition-colors flex-shrink-0 ${
        open
          ? 'bg-accent text-accent-text'
          : 'bg-surface-secondary text-content hover:bg-surface-hover border border-edge'
      }`}
    >
      <Sparkles className="w-3.5 h-3.5 flex-shrink-0" aria-hidden="true" />
      {!compact && <span className="hidden sm:inline">AI Concierge</span>}
    </button>
  )
}

export default function NimiConciergeDrawer(): React.ReactElement | null {
  const open = useConciergeStore((s) => s.open)
  const setOpen = useConciergeStore((s) => s.setOpen)
  const mode = useConciergeStore((s) => s.mode)
  const setMode = useConciergeStore((s) => s.setMode)

  const navigate = useNavigate()
  const tripMatch = useMatch('/trips/:id/*')
  const routeTripId = tripMatch?.params.id ? Number(tripMatch.params.id) : null

  const storeTrip = useTripStore((s) => s.trip)
  const days = useTripStore((s) => s.days)
  const places = useTripStore((s) => s.places)
  const packingItems = useTripStore((s) => s.packingItems)
  const loadTrip = useTripStore((s) => s.loadTrip)

  const activeTrip = routeTripId && storeTrip?.id === routeTripId ? storeTrip : null

  const [prompt, setPrompt] = useState('')
  const [output, setOutput] = useState('')
  const [isStreaming, setIsStreaming] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [isApplying, setIsApplying] = useState(false)
  const [appliedSummary, setAppliedSummary] = useState<ApplyPlanResult | null>(null)

  const abortRef = useRef<AbortController | null>(null)

  // Attach passive lifecycle listeners once on mount — ZERO requireNimiRuntime calls at boot
  useEffect(() => {
    const detach = attachNimiLifecycleListeners()
    return () => {
      abortRef.current?.abort()
      detach()
    }
  }, [])

  // Close drawer on Escape
  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, setOpen])

  const parsedPlan = useMemo(() => parseConciergeOutput(output), [output])
  const canApply = !isStreaming && hasApplicablePlanContent(parsedPlan)
  const stopCount = useMemo(
    () => parsedPlan.days.reduce((sum, d) => sum + d.stops.length, 0),
    [parsedPlan],
  )

  const tripContext: ConciergeTripContext | undefined = useMemo(() => {
    if (!activeTrip) return undefined
    return {
      tripId: activeTrip.id,
      title: activeTrip.title,
      startDate: activeTrip.start_date,
      endDate: activeTrip.end_date,
      currency: activeTrip.currency,
      dayTitles: days.map((d) => d.title || `Day ${d.day_number ?? ''}`).filter(Boolean),
      placeNames: places.map((p) => p.name),
      packingItems: packingItems.map((i) => i.name),
    }
  }, [activeTrip, days, places, packingItems])

  const handleGenerate = async () => {
    const trimmed = prompt.trim()
    if (!trimmed || isStreaming) return

    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller

    setIsStreaming(true)
    setErrorMessage(null)
    setAppliedSummary(null)
    setOutput('')

    const outcome = await runConciergeStream({
      prompt: trimmed,
      mode,
      tripContext,
      signal: controller.signal,
      callbacks: {
        onDelta: (_chunk, fullText) => {
          setOutput(fullText)
        },
      },
    })

    if (abortRef.current === controller) {
      abortRef.current = null
    }
    setIsStreaming(false)

    if (outcome.status === 'connection-required') {
      // Nimi Center slides out with contextual guidance; keep UI quiet with no redundant error toast.
      return
    }
    if (outcome.status === 'error') {
      setErrorMessage(outcome.message)
      return
    }
    if (outcome.status === 'completed') {
      setOutput(outcome.text)
    }
  }

  const handleCancel = () => {
    abortRef.current?.abort()
    abortRef.current = null
    setIsStreaming(false)
  }

  const handleApply = async () => {
    if (!canApply || isApplying) return
    setIsApplying(true)
    setErrorMessage(null)
    try {
      const firstPlaced = places.find((p) => typeof p.lat === 'number' && typeof p.lng === 'number')
      const result = await applyConciergePlanToTrip(parsedPlan, {
        activeTrip,
        existingDays: activeTrip ? days : [],
        existingPackingNames: activeTrip ? packingItems.map((i) => i.name) : [],
        fallbackCoords: firstPlaced ? { lat: firstPlaced.lat!, lng: firstPlaced.lng! } : null,
        promptHint: prompt,
      })
      setAppliedSummary(result)
      if (result.createdTrip) {
        await loadTrip(result.tripId)
        void navigate(`/trips/${result.tripId}`)
      } else {
        await loadTrip(result.tripId)
      }
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to apply plan to trip')
    } finally {
      setIsApplying(false)
    }
  }

  if (!open) return null

  const presets = mode === 'itinerary' ? ITINERARY_PRESETS : PACKING_PRESETS

  const drawer = (
    <div
      className="fixed inset-0 z-[500] flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label="AI Travel Concierge"
    >
      <div
        className="fixed inset-0 bg-black/35 backdrop-blur-[2px]"
        onClick={() => setOpen(false)}
        aria-hidden="true"
      />
      <aside className="relative z-10 flex h-full w-full max-w-[460px] flex-col border-s border-edge bg-surface-card text-content shadow-2xl">
        {/* Drawer Header */}
        <div className="flex items-center justify-between gap-2 border-b border-edge px-4 py-3">
          <div className="flex items-center gap-2 min-w-0">
            <Sparkles className="w-4 h-4 text-accent flex-shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold truncate">AI Travel Concierge</h2>
              <p className="text-xs text-content-muted truncate">
                {activeTrip ? `Target: ${activeTrip.title}` : 'Creates a new trip on Apply'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-shrink-0">
            <nimi-model-pill slot-id={CONCIERGE_SLOT_ID} />
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close AI Travel Concierge"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-content-muted hover:bg-surface-hover hover:text-content transition-colors"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Mode Switch */}
        <div className="flex gap-1.5 border-b border-edge px-4 py-2.5 bg-surface-secondary/50">
          {([
            { id: 'itinerary' as ConciergeMode, label: 'Build Itinerary', Icon: Compass },
            { id: 'packing' as ConciergeMode, label: 'Packing & Tips', Icon: Luggage },
          ]).map(({ id, label, Icon }) => {
            const selected = mode === id
            return (
              <button
                key={id}
                type="button"
                onClick={() => setMode(id)}
                className={`flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                  selected
                    ? 'bg-surface-card text-content shadow-sm border border-edge'
                    : 'text-content-muted hover:text-content hover:bg-surface-hover'
                }`}
              >
                <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{label}</span>
              </button>
            )
          })}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
          <div className="space-y-1.5">
            <label htmlFor="nimi-trek-prompt-input" className="block text-xs font-medium text-content-secondary">
              {mode === 'itinerary'
                ? 'Describe destination, days, style & budget'
                : 'Ask for packing items & local travel tips'}
            </label>
            <textarea
              id="nimi-trek-prompt-input"
              data-testid="nimi-trek-prompt"
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={
                mode === 'itinerary'
                  ? 'e.g. 4-day Kyoto foodie & hidden temples trip in November, moderate budget'
                  : 'e.g. Packing list for crisp November evenings, temple visits, and train travel'
              }
              className="w-full rounded-xl border border-edge bg-surface px-3 py-2 text-sm text-content placeholder:text-content-faint focus:outline-none focus:ring-2 focus:ring-accent resize-y"
            />
            <div className="flex flex-wrap gap-1.5 pt-1">
              {presets.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setPrompt(preset)}
                  className="rounded-lg border border-edge bg-surface-secondary px-2 py-1 text-[11px] text-content-muted hover:text-content hover:bg-surface-hover transition-colors text-left"
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>

          {/* Action Row */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="nimi-trek-run-btn"
              onClick={() => { void handleGenerate() }}
              disabled={isStreaming || !prompt.trim()}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-accent-text transition-opacity disabled:opacity-50"
            >
              {isStreaming ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  <span>Generating…</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" aria-hidden="true" />
                  <span>Generate</span>
                </>
              )}
            </button>

            {isStreaming && (
              <button
                type="button"
                data-testid="nimi-trek-cancel-btn"
                onClick={handleCancel}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-edge bg-surface-secondary px-3 py-2 text-sm font-medium text-content hover:bg-surface-hover transition-colors"
              >
                <Square className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Stop</span>
              </button>
            )}
          </div>

          {errorMessage && (
            <div
              role="alert"
              className="rounded-xl border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger"
            >
              {errorMessage}
            </div>
          )}

          {/* Output Area */}
          {(output || isStreaming) && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs text-content-muted">
                <span>Generated Plan</span>
                {hasApplicablePlanContent(parsedPlan) && (
                  <span>
                    {parsedPlan.days.length > 0 ? `${parsedPlan.days.length}d · ${stopCount} stops` : ''}
                    {parsedPlan.days.length > 0 && parsedPlan.packingItems.length > 0 ? ' · ' : ''}
                    {parsedPlan.packingItems.length > 0 ? `${parsedPlan.packingItems.length} packing` : ''}
                  </span>
                )}
              </div>
              <pre
                data-testid="nimi-trek-output"
                className="max-h-[320px] overflow-auto whitespace-pre-wrap break-words rounded-xl border border-edge bg-surface p-3 font-sans text-xs leading-relaxed text-content"
              >
                {output || 'Waiting for stream…'}
              </pre>
            </div>
          )}

          {appliedSummary && (
            <div className="flex items-start gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
              <Check className="w-4 h-4 flex-shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                Applied to trip: {appliedSummary.daysAdded} day(s), {appliedSummary.placesAdded} place(s),{' '}
                {appliedSummary.packingAdded} packing item(s) added.
              </span>
            </div>
          )}
        </div>

        {/* Drawer Footer */}
        <div className="border-t border-edge px-4 py-3 flex items-center justify-between gap-2 bg-surface-secondary/40">
          <span className="text-[11px] text-content-muted">
            Saved locally in TREK IndexedDB
          </span>
          <button
            type="button"
            data-testid="nimi-trek-apply-btn"
            onClick={() => { void handleApply() }}
            disabled={!canApply || isApplying}
            className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-4 py-2 text-xs font-semibold text-accent-text transition-opacity disabled:opacity-40"
          >
            {isApplying ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                <span>Applying…</span>
              </>
            ) : (
              <>
                <Check className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Apply to Trip</span>
              </>
            )}
          </button>
        </div>
      </aside>
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(drawer, document.body) : drawer
}
