import { create } from "zustand";
import type { MarkdownViewState, RecipeEditorState } from "@/stores/types";

interface ViewState {
  commandPickerOpen: boolean;
  commandPickerIndex: number;
  viewingMarkdown: MarkdownViewState | null;
  recipeEditor: RecipeEditorState | null;
  paletteOpen: boolean;
  /** The find across all chats, with the text it opened with; null while closed. */
  chatSearch: { readonly query: string } | null;
  newAutomationRequested: boolean;
  modalOrigin: { x: number; y: number } | null;
  shortcutsOpen: boolean;
}

interface ViewActions {
  setCommandPickerOpen: (open: boolean) => void;
  setCommandPickerIndex: (index: number) => void;
  setViewingMarkdown: (view: MarkdownViewState | null) => void;
  openRecipeEditor: (editor: RecipeEditorState | null) => void;
  setNewAutomationRequested: (requested: boolean) => void;
  setModalOrigin: (origin: { x: number; y: number } | null) => void;
  toggleShortcuts: () => void;
  closeShortcuts: () => void;
  openPalette: () => void;
  closePalette: () => void;
  togglePalette: () => void;
  openChatSearch: (query?: string) => void;
  closeChatSearch: () => void;
}

export const useViewStore = create<ViewState & ViewActions>((set) => ({
  commandPickerOpen: false,
  commandPickerIndex: 0,
  viewingMarkdown: null,
  recipeEditor: null,
  paletteOpen: false,
  chatSearch: null,
  newAutomationRequested: false,
  modalOrigin: null,
  shortcutsOpen: false,
  setCommandPickerOpen: (commandPickerOpen) => set({ commandPickerOpen, commandPickerIndex: 0 }),
  setCommandPickerIndex: (commandPickerIndex) => set({ commandPickerIndex }),
  setViewingMarkdown: (viewingMarkdown) => set({ viewingMarkdown }),
  openRecipeEditor: (recipeEditor) => set({ recipeEditor }),
  setNewAutomationRequested: (newAutomationRequested) => set({ newAutomationRequested }),
  setModalOrigin: (modalOrigin) => set({ modalOrigin }),
  toggleShortcuts: () => set((s) => ({ shortcutsOpen: !s.shortcutsOpen })),
  closeShortcuts: () => set({ shortcutsOpen: false }),
  openPalette: () => set({ paletteOpen: true }),
  closePalette: () => set({ paletteOpen: false }),
  togglePalette: () => set((s) => ({ paletteOpen: !s.paletteOpen })),
  openChatSearch: (query = "") => set({ chatSearch: { query } }),
  closeChatSearch: () => set({ chatSearch: null })
}));

export const viewState = (): ViewState & ViewActions => useViewStore.getState();
