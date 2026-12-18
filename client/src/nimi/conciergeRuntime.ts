import {
  getNimiShell,
  isNimiConnectionRequiredResult,
  requireNimiRuntime,
  type NimiAppScope,
  type NimiShellElement,
} from '@nimiplatform/app-shell'
import type { NimiLocalAppTextMessage, NimiLocalAppTextTurnEvent } from '@nimiplatform/sdk/app'

export const CONCIERGE_SLOT_ID = 'concierge' as const

export type ConciergeMode = 'itinerary' | 'packing'

export interface ConciergeTripContext {
  tripId?: number
  title?: string
  startDate?: string | null
  endDate?: string | null
  currency?: string
  dayTitles?: string[]
  placeNames?: string[]
  packingItems?: string[]
}

export interface ConciergeStreamCallbacks {
  onDelta?: (chunk: string, fullText: string) => void
}

export type ConciergeRunOutcome =
  | { status: 'completed'; text: string }
  | { status: 'connection-required' }
  | { status: 'cancelled'; text: string }
  | { status: 'error'; message: string; text: string }

const activeControllers = new Set<AbortController>()
let scopeListenerAttached = false
let currentScope: NimiAppScope | null = null

export function getActiveNimiScope(): NimiAppScope | null {
  return currentScope ?? getNimiShell()?.scope ?? null
}

/**
 * Cancels ONLY active in-flight AI streams. NEVER clears or modifies local
 * TREK trips, itineraries, packing lists, budgets, or Dexie storage.
 */
export function cancelActiveConciergeStreams(reason = 'Nimi scope disconnected'): void {
  for (const ctrl of Array.from(activeControllers)) {
    try {
      ctrl.abort(new DOMException(reason, 'AbortError'))
    } catch {
      ctrl.abort()
    }
  }
}

/**
 * Passively binds lifecycle listeners on the single `<nimi-shell>` sibling.
 * - NEVER calls `requireNimiRuntime({ silent: false })` on startup.
 * - NEVER wipes local user trips/itineraries on `nimi:scope-change({ scope: null })`.
 * - ONLY aborts in-flight AI streams when scope drops or aborts.
 */
export function attachNimiLifecycleListeners(root?: ParentNode): () => void {
  if (typeof document === 'undefined') return () => undefined
  const target: EventTarget = getNimiShell(root) ?? document

  const onScopeChange = (event: Event) => {
    const detail = (event as CustomEvent<{ scope?: NimiAppScope | null; reason?: string; retained?: boolean }>).detail
    const nextScope = detail?.scope ?? null
    currentScope = nextScope
    if (!nextScope) {
      cancelActiveConciergeStreams(detail?.reason || 'transient-disconnect')
    }
  }

  const onDisconnected = (event: Event) => {
    const detail = (event as CustomEvent<{ retained?: boolean; manual?: boolean }>).detail
    currentScope = null
    cancelActiveConciergeStreams(detail?.manual ? 'manual-disconnect' : 'disconnected')
  }

  const onRevoked = () => {
    currentScope = null
    cancelActiveConciergeStreams('revoked')
  }

  target.addEventListener('nimi:scope-change', onScopeChange)
  target.addEventListener('nimi:disconnected', onDisconnected)
  target.addEventListener('nimi:revoked', onRevoked)
  scopeListenerAttached = true

  return () => {
    target.removeEventListener('nimi:scope-change', onScopeChange)
    target.removeEventListener('nimi:disconnected', onDisconnected)
    target.removeEventListener('nimi:revoked', onRevoked)
    scopeListenerAttached = false
  }
}

export function isNimiLifecycleAttached(): boolean {
  return scopeListenerAttached
}

export function buildConciergeMessages(
  prompt: string,
  mode: ConciergeMode,
  context?: ConciergeTripContext,
): NimiLocalAppTextMessage[] {
  const ctxLines: string[] = []
  if (context?.title) ctxLines.push(`Active trip: ${context.title}`)
  if (context?.startDate || context?.endDate) {
    ctxLines.push(`Dates: ${context.startDate || '?'} to ${context.endDate || '?'}`)
  }
  if (context?.currency) ctxLines.push(`Currency: ${context.currency}`)
  if (context?.dayTitles?.length) {
    ctxLines.push(`Existing days: ${context.dayTitles.slice(0, 10).join(', ')}`)
  }
  if (context?.placeNames?.length) {
    ctxLines.push(`Existing places: ${context.placeNames.slice(0, 16).join(', ')}`)
  }
  if (context?.packingItems?.length) {
    ctxLines.push(`Already packed/listed: ${context.packingItems.slice(0, 20).join(', ')}`)
  }

  const systemText =
    mode === 'itinerary'
      ? [
          'You are TREK AI Travel Concierge, an expert itinerary architect.',
          'Respond with a concise human-readable plan followed by a single fenced ```json block matching this exact schema so TREK can apply it directly to the trip:',
          '```json',
          '{',
          '  "title": "Optional trip title",',
          '  "currency": "JPY",',
          '  "days": [',
          '    {',
          '      "title": "Neighborhood or Theme",',
          '      "notes": "Transit or pacing tip",',
          '      "stops": [',
          '        {',
          '          "name": "Place Name",',
          '          "time": "09:00",',
          '          "endTime": "11:00",',
          '          "address": "Short address or district",',
          '          "description": "Why visit and what to order/see",',
          '          "lat": 35.0116,',
          '          "lng": 135.7681,',
          '          "category": "Sightseeing | Food & Drink | Nature & Parks | Shopping | Transport",',
          '          "estimatedCost": 1500',
          '        }',
          '      ]',
          '    }',
          '  ],',
          '  "packingItems": [{ "name": "Item", "category": "Clothing | Essentials | Tech | Documents", "quantity": 1 }],',
          '  "tips": ["Concise practical local tip"]',
          '}',
          '```',
          'Provide accurate coordinates when known and avoid duplicating existing places unless asked.',
        ].join('\n')
      : [
          'You are TREK AI Travel Concierge specializing in smart packing lists and local travel advice.',
          'Respond with concise local travel tips followed by a single fenced ```json block:',
          '```json',
          '{',
          '  "days": [],',
          '  "packingItems": [{ "name": "Item name", "category": "Clothing | Essentials | Tech | Documents | Toiletries", "quantity": 1 }],',
          '  "tips": ["Practical local tip tailored to season, transit, and etiquette"]',
          '}',
          '```',
          'Do not repeat items already on the traveler’s packing list.',
        ].join('\n')

  const userText = ctxLines.length > 0
    ? `Trip context:\n${ctxLines.join('\n')}\n\nRequest:\n${prompt.trim()}`
    : prompt.trim()

  return [
    { role: 'system', text: systemText },
    { role: 'user', text: userText },
  ]
}

export async function runConciergeStream(params: {
  prompt: string
  mode: ConciergeMode
  tripContext?: ConciergeTripContext
  signal?: AbortSignal
  callbacks?: ConciergeStreamCallbacks
  root?: ParentNode
}): Promise<ConciergeRunOutcome> {
  const { prompt, mode, tripContext, callbacks, root } = params
  const localController = new AbortController()
  activeControllers.add(localController)

  const onExternalAbort = () => {
    localController.abort(params.signal?.reason)
  }
  if (params.signal) {
    if (params.signal.aborted) {
      activeControllers.delete(localController)
      return { status: 'cancelled', text: '' }
    }
    params.signal.addEventListener('abort', onExternalAbort, { once: true })
  }

  let fullText = ''

  try {
    const runtimeResult = await requireNimiRuntime({
      feature: 'AI Travel Concierge',
      action: 'ai',
      slotId: CONCIERGE_SLOT_ID,
      root,
      signal: localController.signal,
    })

    if (isNimiConnectionRequiredResult(runtimeResult)) {
      return { status: 'connection-required' }
    }

    const { scope } = runtimeResult
    currentScope = scope

    const messages = buildConciergeMessages(prompt, mode, tripContext)
    const stream = await scope.client.ai.text.streamTurn({
      selection: { slotId: CONCIERGE_SLOT_ID },
      messages,
    })

    const cancelStream = () => {
      void stream.cancel().catch(() => undefined)
    }

    const onLocalAbort = () => cancelStream()
    const onScopeAbort = () => {
      localController.abort(scope.signal.reason)
      cancelStream()
    }

    if (localController.signal.aborted || scope.signal.aborted) {
      cancelStream()
      return { status: 'cancelled', text: fullText }
    }

    localController.signal.addEventListener('abort', onLocalAbort, { once: true })
    scope.signal.addEventListener('abort', onScopeAbort, { once: true })

    try {
      for await (const event of stream as AsyncIterable<NimiLocalAppTextTurnEvent>) {
        if (localController.signal.aborted || scope.signal.aborted) {
          cancelStream()
          return { status: 'cancelled', text: fullText }
        }
        if (event.type === 'delta' && typeof event.text === 'string') {
          fullText += event.text
          callbacks?.onDelta?.(event.text, fullText)
        } else if (event.type === 'failed') {
          const reason = event.actionHint || event.reasonCode || 'AI generation failed'
          return { status: 'error', message: reason, text: fullText }
        } else if (event.type === 'completed') {
          if (localController.signal.aborted || scope.signal.aborted) {
            return { status: 'cancelled', text: fullText }
          }
          return { status: 'completed', text: fullText }
        }
      }
      if (localController.signal.aborted || scope.signal.aborted) {
        return { status: 'cancelled', text: fullText }
      }
      return { status: 'completed', text: fullText }
    } finally {
      localController.signal.removeEventListener('abort', onLocalAbort)
      scope.signal.removeEventListener('abort', onScopeAbort)
    }
  } catch (err: unknown) {
    if (localController.signal.aborted || params.signal?.aborted) {
      return { status: 'cancelled', text: fullText }
    }
    const name = err && typeof err === 'object' && 'name' in err ? String((err as { name?: unknown }).name) : ''
    if (name === 'AbortError') {
      return { status: 'cancelled', text: fullText }
    }
    const message = err instanceof Error ? err.message : 'Unable to generate travel plan'
    return { status: 'error', message, text: fullText }
  } finally {
    params.signal?.removeEventListener('abort', onExternalAbort)
    activeControllers.delete(localController)
  }
}

export function getConciergeShell(root?: ParentNode): NimiShellElement | null {
  return getNimiShell(root)
}
