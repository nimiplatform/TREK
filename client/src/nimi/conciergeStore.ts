import { create } from 'zustand'
import type { ApplyPlanResult } from './itineraryParser'

export type ConciergeMode = 'itinerary' | 'packing'

export type ConciergeStreamStatus = 'idle' | 'streaming' | 'completed' | 'interrupted' | 'failed'

export interface ConciergeUiState {
  open: boolean
  mode: ConciergeMode
  prompt: string
  output: string
  streamStatus: ConciergeStreamStatus
  interruptionReason: string | null
  errorMessage: string | null
  appliedSummary: ApplyPlanResult | null
  revoked: boolean
  revokedReasonCode: string | null
  activeViewKey: string | null
  lastAccountViewKey: string | null
  sessionEpoch: number
  setOpen: (open: boolean) => void
  toggle: () => void
  setMode: (mode: ConciergeMode) => void
  setPrompt: (prompt: string) => void
  setOutput: (output: string) => void
  setStreamStatus: (status: ConciergeStreamStatus) => void
  setInterruptionReason: (reason: string | null) => void
  setErrorMessage: (message: string | null) => void
  setAppliedSummary: (summary: ApplyPlanResult | null) => void
  setSessionViewKey: (viewKey: string | null, opts?: { updateLastAccount?: boolean; clearLastAccount?: boolean }) => void
  setRevoked: (revoked: boolean, reasonCode?: string | null) => void
  clearSessionState: (opts?: { preserveRevoked?: boolean; preserveViewKey?: boolean }) => void
  resetForTests: () => void
}

const INITIAL_STATE = {
  open: false,
  mode: 'itinerary' as ConciergeMode,
  prompt: '',
  output: '',
  streamStatus: 'idle' as ConciergeStreamStatus,
  interruptionReason: null as string | null,
  errorMessage: null as string | null,
  appliedSummary: null as ApplyPlanResult | null,
  revoked: false,
  revokedReasonCode: null as string | null,
  activeViewKey: null as string | null,
  lastAccountViewKey: null as string | null,
  sessionEpoch: 0,
}

export const useConciergeStore = create<ConciergeUiState>((set) => ({
  ...INITIAL_STATE,
  setOpen: (open) => set({ open }),
  toggle: () => set((s) => ({ open: !s.open })),
  setMode: (mode) => set({ mode }),
  setPrompt: (prompt) => set({ prompt }),
  setOutput: (output) => set({ output }),
  setStreamStatus: (streamStatus) => set({ streamStatus }),
  setInterruptionReason: (interruptionReason) => set({ interruptionReason }),
  setErrorMessage: (errorMessage) => set({ errorMessage }),
  setAppliedSummary: (appliedSummary) => set({ appliedSummary }),
  setSessionViewKey: (viewKey, opts) =>
    set((s) => ({
      activeViewKey: viewKey,
      lastAccountViewKey: opts?.clearLastAccount
        ? null
        : opts?.updateLastAccount && viewKey
          ? viewKey
          : s.lastAccountViewKey,
    })),
  setRevoked: (revoked, reasonCode = null) =>
    set({
      revoked,
      revokedReasonCode: revoked ? reasonCode : null,
    }),
  clearSessionState: (opts) =>
    set((s) => ({
      prompt: '',
      output: '',
      streamStatus: 'idle',
      interruptionReason: null,
      errorMessage: null,
      appliedSummary: null,
      revoked: opts?.preserveRevoked ? s.revoked : false,
      revokedReasonCode: opts?.preserveRevoked ? s.revokedReasonCode : null,
      activeViewKey: opts?.preserveViewKey ? s.activeViewKey : null,
      lastAccountViewKey: opts?.preserveViewKey ? s.lastAccountViewKey : null,
      sessionEpoch: s.sessionEpoch + 1,
    })),
  resetForTests: () => set({ ...INITIAL_STATE }),
}))
