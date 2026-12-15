import { create } from "zustand";
import type { MarkdownViewState } from "@/stores/peek-types";

interface ViewState {
  commandPickerOpen: boolean;
  commandPickerIndex: number;
  viewingMarkdown: MarkdownViewState | null;
  palette: { readonly query: string } | null;
  newAutomationRequested: boolean;
  newSpaceOpen: boolean;
  modalOrigin: { x: number; y: number } | null;
  shortcutsOpen: boolean;
}

interface ViewActions {
  setCommandPickerOpen: (open: boolean) => void;
  setCommandPickerIndex: (index: number) => void;
  setViewingMarkdown: (view: MarkdownViewState | null) => void;
  setNewAutomationRequested: (requested: boolean) => void;
  openNewSpace: () => void;
  closeNewSpace: () => void;
  setModalOrigin: (origin: { x: number; y: number } | null) => void;
  toggleShortcuts: () => void;
  closeShortcuts: () => void;
  openPalette: (query?: string) => void;
  closePalette: () => void;
  togglePalette: () => void;
}

export const useViewStore = create<ViewState & ViewActions>((set) => ({
  commandPickerOpen: false,
  commandPickerIndex: 0,
  viewingMarkdown: null,
  palette: null,
  newAutomationRequested: false,
  newSpaceOpen: false,
  modalOrigin: null,
  shortcutsOpen: false,
  setCommandPickerOpen: (commandPickerOpen) => set({ commandPickerOpen, commandPickerIndex: 0 }),
  setCommandPickerIndex: (commandPickerIndex) => set({ commandPickerIndex }),
  setViewingMarkdown: (viewingMarkdown) => set({ viewingMarkdown }),
  setNewAutomationRequested: (newAutomationRequested) => set({ newAutomationRequested }),
  openNewSpace: () => set({ newSpaceOpen: true }),
  closeNewSpace: () => set({ newSpaceOpen: false }),
  setModalOrigin: (modalOrigin) => set({ modalOrigin }),
  toggleShortcuts: () => set((s) => ({ shortcutsOpen: !s.shortcutsOpen })),
  closeShortcuts: () => set({ shortcutsOpen: false }),
  openPalette: (query = "") => set({ palette: { query } }),
  closePalette: () => set({ palette: null }),
  togglePalette: () => set((s) => ({ palette: s.palette === null ? { query: "" } : null }))
}));

export const viewState = (): ViewState & ViewActions => useViewStore.getState();
