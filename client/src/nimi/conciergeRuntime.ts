import {
  getNimiShell,
  isNimiConnectionRequiredResult,
  isNimiSlotReady,
  requireNimiRuntime,
  type NimiAppScope,
  type NimiAppSessionSnapshot,
  type NimiScopeChangeReason,
  type NimiShellElement,
} from '@nimiplatform/app-shell'
import type { NimiLocalAppTextMessage, NimiLocalAppTextTurnEvent } from '@nimiplatform/sdk/app'
import { useConciergeStore, type ConciergeMode } from './conciergeStore'

export const CONCIERGE_SLOT_ID = 'concierge' as const

export type { ConciergeMode }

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
  | { status: 'cancelled'; text: string; reason?: string }
  | { status: 'error'; message: string; text: string }

interface TrackedController {
  controller: AbortController
  abortReason: string | null
}

const activeControllers = new Set<TrackedController>()
let scopeListenerAttached = false
let currentScope: NimiAppScope | null = null
let hadSignedInIdentity = false

/**
 * Canonical revocation / pause reason codes defined by `@nimiplatform/app-shell@0.27.0`.
 */
export const NIMI_REVOCATION_REASON_CODES = new Set<string>([
  'RUNTIME_CLIENT_SOURCE_PAUSED',
  'RUNTIME_CLIENT_NOT_ADMITTED',
  'SOURCE_NOT_ALLOWED',
  'RUNTIME_CLIENT_CONTEXT_INVALID',
  'PRIMARY_RUNTIME_BINDING_CHANGED',
  'RUNTIME_CLIENT_SOURCE_CHANGED',
])

export function isNimiRevocationReasonCode(reasonCode: unknown): boolean {
  return typeof reasonCode === 'string' && NIMI_REVOCATION_REASON_CODES.has(reasonCode)
}

function normalizeViewKey(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

/**
 * Unified stable view key resolver aligned with `@nimiplatform/app-shell@0.27.0`:
 *   `detail.viewKey ?? snapshot?.webView?.viewKey ?? scope?.viewKey ?? null`
 * Never mixes `identity.viewKey` (`identity-*`) with `webView.viewKey` (`web-*-*`)
 * or `scope.viewKey` (`connection-*`), keeping Hosted Web (`web-*-*`) stable across
 * connection churn (`connection-1 -> connection-2`) and Desktop (`webView === null`)
 * consistent across `nimi:scope-change` and same-tick `nimi:state-change`.
 */
export function resolveStableNimiViewKey(
  shell: NimiShellElement | null,
  detail?: { viewKey?: string | null; scope?: NimiAppScope | null; snapshot?: NimiAppSessionSnapshot | null },
): string | null {
  const snapshot = detail?.snapshot ?? shell?.snapshot ?? null
  const scope =
    detail?.scope !== undefined
      ? detail.scope
      : snapshot?.runtime?.status === 'connected'
        ? snapshot.runtime.scope
        : (snapshot?.webView?.scope ?? shell?.scope ?? null)
  return (
    normalizeViewKey(detail?.viewKey) ??
    normalizeViewKey(snapshot?.webView?.viewKey) ??
    normalizeViewKey(scope?.viewKey) ??
    null
  )
}

export function getActiveNimiScope(): NimiAppScope | null {
  return currentScope ?? getNimiShell()?.scope ?? null
}

export function getActiveNimiViewKey(root?: ParentNode): string | null {
  return useConciergeStore.getState().activeViewKey ?? resolveStableNimiViewKey(getNimiShell(root))
}

export function isNimiSessionRevoked(): boolean {
  return useConciergeStore.getState().revoked
}

/**
 * Passive readiness probe using `@nimiplatform/app-shell` `isNimiSlotReady`.
 * Never invokes `requireNimiRuntime()` or auto-opens Nimi Center.
 */
export function isConciergeSlotReady(root?: ParentNode): boolean {
  const shell = getNimiShell(root)
  if (!shell || typeof shell.getSlotState !== 'function') return false
  return isNimiSlotReady(shell.getSlotState(CONCIERGE_SLOT_ID))
}

/**
 * Cancels ONLY active in-flight AI streams. NEVER clears or modifies local
 * TREK trips, itineraries, packing lists, budgets, or Dexie storage.
 */
export function cancelActiveConciergeStreams(reason = 'Nimi scope disconnected'): void {
  for (const entry of Array.from(activeControllers)) {
    entry.abortReason = reason
    try {
      entry.controller.abort(new DOMException(reason, 'AbortError'))
    } catch {
      entry.controller.abort()
    }
  }
}

function handleCrossAccountTransition(nextViewKey: string | null): void {
  if (!nextViewKey) return
  const store = useConciergeStore.getState()
  const prevAccountKey = store.lastAccountViewKey
  if (prevAccountKey && prevAccountKey !== nextViewKey) {
    cancelActiveConciergeStreams('session-changed')
    store.clearSessionState()
  }
  store.setSessionViewKey(nextViewKey, { updateLastAccount: true })
}

function handleExplicitSignOut(): void {
  currentScope = null
  hadSignedInIdentity = false
  cancelActiveConciergeStreams('signed-out')
  const store = useConciergeStore.getState()
  // Explicit signed-out clears revocation latch, active/last viewKeys, and private AI drafts.
  store.clearSessionState({ preserveRevoked: false, preserveViewKey: false })
}

function handleRevocation(reasonCode?: string | null): void {
  currentScope = null
  cancelActiveConciergeStreams('revoked')
  const store = useConciergeStore.getState()
  store.setRevoked(true, reasonCode ?? null)
  store.clearSessionState({ preserveRevoked: true, preserveViewKey: false })
}

function syncFromSnapshot(shell: NimiShellElement | null, snapshot: NimiAppSessionSnapshot | null): void {
  if (!snapshot) return

  // 1. Check pendingRevocation and all 6 @nimiplatform/app-shell@0.27.0 revocation reason codes FIRST.
  const issueReasonCode = snapshot.issue?.reasonCode ?? null
  if (snapshot.pendingRevocation || isNimiRevocationReasonCode(issueReasonCode)) {
    handleRevocation(issueReasonCode)
    return
  }

  // 2. Explicit signed-out (including nimi:state-change-only after manual-disconnect or revoked)
  //    clears the revocation latch and all private session state.
  const isExplicitSignedOut =
    snapshot.runtime?.status === 'disconnected' && snapshot.runtime.reason === 'signed-out'
  if (isExplicitSignedOut) {
    handleExplicitSignOut()
    return
  }

  // 3. Non-explicit signed-out: clear private state when a signed-in session existed,
  //    preserving an active revocation latch (e.g. same-tick nimi:state-change after unexpectedSignOut)
  //    while never wiping an unsent guest prompt when a guest cancels sign-in.
  if (snapshot.identity?.status === 'signed-out') {
    const store = useConciergeStore.getState()
    const shouldClear = Boolean(
      hadSignedInIdentity || currentScope || store.activeViewKey || store.lastAccountViewKey || store.revoked,
    )
    currentScope = null
    hadSignedInIdentity = false
    cancelActiveConciergeStreams('signed-out')
    if (shouldClear) {
      store.clearSessionState({ preserveRevoked: store.revoked, preserveViewKey: false })
    }
    return
  }

  if (snapshot.identity?.status === 'signed-in') {
    hadSignedInIdentity = true
  }

  const nextViewKey = resolveStableNimiViewKey(shell, { snapshot })
  if (nextViewKey) {
    handleCrossAccountTransition(nextViewKey)
  }

  if (snapshot.runtime?.status === 'connected') {
    currentScope = snapshot.runtime.scope
    hadSignedInIdentity = true
    useConciergeStore.getState().setRevoked(false, null)
  } else if (snapshot.runtime?.status === 'disconnected' || snapshot.runtime?.status === 'unavailable') {
    currentScope = null
    const disconnectReason =
      snapshot.runtime.status === 'disconnected' ? snapshot.runtime.reason || 'disconnected' : 'unavailable'
    cancelActiveConciergeStreams(disconnectReason)
    if (!snapshot.webView?.viewKey) {
      const store = useConciergeStore.getState()
      if (store.activeViewKey || store.lastAccountViewKey || store.output) {
        store.clearSessionState({ preserveRevoked: true, preserveViewKey: false })
      }
    }
  }
}

/**
 * Passively binds lifecycle listeners on the single `<nimi-shell>` sibling.
 * - NEVER calls `requireNimiRuntime({ silent: false })` on startup.
 * - NEVER wipes local user trips/itineraries on `nimi:scope-change({ scope: null })`.
 * - Preserves retained prompt/draft work across same-account transient disconnects (`retained: true`).
 * - Cleans up account-scoped AI concierge state on `signed-out`, `revoked`, `retained: false`,
 *   and cross-account `viewKey` changes, and clears revocation on explicit `signed-out`.
 */
export function attachNimiLifecycleListeners(root?: ParentNode): () => void {
  if (typeof document === 'undefined') return () => undefined
  const shell = getNimiShell(root)
  const target: EventTarget = shell ?? document

  if (shell?.snapshot) {
    syncFromSnapshot(shell, shell.snapshot)
  } else if (shell?.scope) {
    currentScope = shell.scope
    const initialKey = resolveStableNimiViewKey(shell, { scope: shell.scope })
    if (initialKey) {
      useConciergeStore.getState().setSessionViewKey(initialKey, { updateLastAccount: true })
    }
  }

  const onReady = (event: Event) => {
    const detail = (event as CustomEvent<{ shell?: NimiShellElement; snapshot?: NimiAppSessionSnapshot }>).detail
    const activeShell = detail?.shell ?? getNimiShell(root)
    if (detail?.snapshot) {
      syncFromSnapshot(activeShell, detail.snapshot)
    }
  }

  const onScopeChange = (event: Event) => {
    const detail = (
      event as CustomEvent<{
        scope?: NimiAppScope | null
        viewKey?: string | null
        reason?: NimiScopeChangeReason | string
        retained?: boolean
      }>
    ).detail
    const activeShell = getNimiShell(root)
    const nextScope = detail?.scope ?? null
    const reason = detail?.reason
    const retained = detail?.retained

    if (reason === 'signed-out') {
      handleExplicitSignOut()
      return
    }

    if (reason === 'revoked') {
      handleRevocation(activeShell?.snapshot?.issue?.reasonCode ?? null)
      return
    }

    if (!nextScope) {
      currentScope = null
      cancelActiveConciergeStreams(reason || 'transient-disconnect')
      if (retained === false) {
        useConciergeStore.getState().clearSessionState({ preserveRevoked: true, preserveViewKey: false })
      } else {
        const retainedKey = resolveStableNimiViewKey(activeShell, detail)
        if (retainedKey) {
          useConciergeStore.getState().setSessionViewKey(retainedKey, { updateLastAccount: true })
        }
      }
      return
    }

    const nextViewKey = resolveStableNimiViewKey(activeShell, detail)
    handleCrossAccountTransition(nextViewKey)
    currentScope = nextScope
    hadSignedInIdentity = true
    if (
      !activeShell?.snapshot?.pendingRevocation &&
      !isNimiRevocationReasonCode(activeShell?.snapshot?.issue?.reasonCode)
    ) {
      useConciergeStore.getState().setRevoked(false, null)
    }
  }

  const onStateChange = (event: Event) => {
    const detail = (event as CustomEvent<{ snapshot?: NimiAppSessionSnapshot }>).detail
    if (detail?.snapshot) {
      syncFromSnapshot(getNimiShell(root), detail.snapshot)
    }
  }

  const onDisconnected = (event: Event) => {
    const detail = (event as CustomEvent<{ retained?: boolean; manual?: boolean }>).detail
    currentScope = null
    cancelActiveConciergeStreams(detail?.manual ? 'manual-disconnect' : 'disconnected')
    if (detail?.retained === false) {
      useConciergeStore.getState().clearSessionState({ preserveRevoked: true, preserveViewKey: false })
    }
  }

  const onRevoked = (event: Event) => {
    const detail = (event as CustomEvent<{ reasonCode?: string }>).detail
    handleRevocation(detail?.reasonCode ?? null)
  }

  target.addEventListener('nimi:ready', onReady)
  target.addEventListener('nimi:scope-change', onScopeChange)
  target.addEventListener('nimi:state-change', onStateChange)
  target.addEventListener('nimi:disconnected', onDisconnected)
  target.addEventListener('nimi:revoked', onRevoked)
  scopeListenerAttached = true

  return () => {
    target.removeEventListener('nimi:ready', onReady)
    target.removeEventListener('nimi:scope-change', onScopeChange)
    target.removeEventListener('nimi:state-change', onStateChange)
    target.removeEventListener('nimi:disconnected', onDisconnected)
    target.removeEventListener('nimi:revoked', onRevoked)
    scopeListenerAttached = false
  }
}

export function isNimiLifecycleAttached(): boolean {
  return scopeListenerAttached
}

export function resetConciergeRuntimeForTests(): void {
  cancelActiveConciergeStreams('test-reset')
  activeControllers.clear()
  currentScope = null
  hadSignedInIdentity = false
  scopeListenerAttached = false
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

function readAbortReason(tracked: TrackedController, externalSignal?: AbortSignal): string {
  if (tracked.abortReason) return tracked.abortReason
  const raw = tracked.controller.signal.reason ?? externalSignal?.reason
  if (typeof raw === 'string' && raw.trim()) return raw.trim()
  if (raw instanceof Error && raw.message) return raw.message
  return 'user-cancelled'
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
  const tracked: TrackedController = { controller: localController, abortReason: null }
  activeControllers.add(tracked)

  const onExternalAbort = () => {
    if (!tracked.abortReason) {
      tracked.abortReason =
        typeof params.signal?.reason === 'string' && params.signal.reason.trim()
          ? params.signal.reason.trim()
          : 'user-cancelled'
    }
    localController.abort(params.signal?.reason)
  }
  if (params.signal) {
    if (params.signal.aborted) {
      activeControllers.delete(tracked)
      return { status: 'cancelled', text: '', reason: readAbortReason(tracked, params.signal) }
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
    const nextViewKey = resolveStableNimiViewKey(getNimiShell(root), { scope })
    handleCrossAccountTransition(nextViewKey)
    currentScope = scope
    hadSignedInIdentity = true
    useConciergeStore.getState().setRevoked(false, null)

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
      if (!tracked.abortReason) tracked.abortReason = 'scope-aborted'
      localController.abort(scope.signal.reason)
      cancelStream()
    }

    if (localController.signal.aborted || scope.signal.aborted) {
      cancelStream()
      return { status: 'cancelled', text: fullText, reason: readAbortReason(tracked, params.signal) }
    }

    localController.signal.addEventListener('abort', onLocalAbort, { once: true })
    scope.signal.addEventListener('abort', onScopeAbort, { once: true })

    try {
      for await (const event of stream as AsyncIterable<NimiLocalAppTextTurnEvent>) {
        if (localController.signal.aborted || scope.signal.aborted) {
          cancelStream()
          return { status: 'cancelled', text: fullText, reason: readAbortReason(tracked, params.signal) }
        }
        if (event.type === 'delta' && typeof event.text === 'string') {
          fullText += event.text
          callbacks?.onDelta?.(event.text, fullText)
        } else if (event.type === 'failed') {
          const reason = event.actionHint || event.reasonCode || 'AI generation failed'
          return { status: 'error', message: reason, text: fullText }
        } else if (event.type === 'completed') {
          if (localController.signal.aborted || scope.signal.aborted) {
            return { status: 'cancelled', text: fullText, reason: readAbortReason(tracked, params.signal) }
          }
          if (event.finishReason === 'length') {
            return { status: 'cancelled', text: fullText, reason: 'output-truncated' }
          }
          if (event.finishReason === 'content-filter') {
            return { status: 'cancelled', text: fullText, reason: 'content-filtered' }
          }
          return { status: 'completed', text: fullText }
        }
      }
      if (localController.signal.aborted || scope.signal.aborted) {
        return { status: 'cancelled', text: fullText, reason: readAbortReason(tracked, params.signal) }
      }
      // Stream terminated without a `completed` event (premature EOF / mid-stream drop):
      // never report a partial/interrupted stream as a completed itinerary.
      return { status: 'cancelled', text: fullText, reason: 'stream-interrupted' }
    } finally {
      localController.signal.removeEventListener('abort', onLocalAbort)
      scope.signal.removeEventListener('abort', onScopeAbort)
    }
  } catch (err: unknown) {
    if (localController.signal.aborted || params.signal?.aborted) {
      return { status: 'cancelled', text: fullText, reason: readAbortReason(tracked, params.signal) }
    }
    const name = err && typeof err === 'object' && 'name' in err ? String((err as { name?: unknown }).name) : ''
    if (name === 'AbortError') {
      return { status: 'cancelled', text: fullText, reason: readAbortReason(tracked, params.signal) }
    }
    const message = err instanceof Error ? err.message : 'Unable to generate travel plan'
    return { status: 'error', message, text: fullText }
  } finally {
    params.signal?.removeEventListener('abort', onExternalAbort)
    activeControllers.delete(tracked)
  }
}

export function getConciergeShell(root?: ParentNode): NimiShellElement | null {
  return getNimiShell(root)
}
