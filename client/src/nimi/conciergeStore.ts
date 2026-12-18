import { create } from 'zustand'
import type { ConciergeMode } from './conciergeRuntime'

interface ConciergeUiState {
  open: boolean
  mode: ConciergeMode
  setOpen: (open: boolean) => void
  toggle: () => void
  setMode: (mode: ConciergeMode) => void
}

export const useConciergeStore = create<ConciergeUiState>((set) => ({
  open: false,
  mode: 'itinerary',
  setOpen: (open) => set({ open }),
  toggle: () => set((s) => ({ open: !s.open })),
  setMode: (mode) => set({ mode }),
}))
