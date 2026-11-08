import { useViewStore } from "@/stores/view";
import {
  goBack,
  goForward,
  navigateHome,
  navigateNewChat,
  navigateToSpace,
  navigateToPanel
} from "@/actions/navigation";
import { chatFindHostMounted, requestChatFind, requestDictation } from "@/features/chat";
import { placeCaretAtEnd } from "@/lib/dom/caret";
import { hasBlockingOverlay } from "@/lib/dom/overlayStack";
import { redirectsTypingToComposer } from "@/lib/dom/keyboard";
import { useShortcut, useUnhandledKey } from "@/lib/shell/shortcutLayer";
import { useStore } from "@/stores";
import { selectDraft } from "@/stores/composer-draft";

export function useShellShortcuts({
  routeOwnsRail,
  toggleSidebarCollapsed
}: {
  readonly routeOwnsRail: boolean;
  readonly toggleSidebarCollapsed: () => void;
}): void {
  const openPanel = useStore((s) => s.openPanel);
  const act = (go: () => void) => (event: KeyboardEvent) => {
    event.preventDefault();
    go();
    return true;
  };

  useShortcut("toggleSidebar", (event) => {
    if (routeOwnsRail) return false;
    event.preventDefault();
    toggleSidebarCollapsed();
    return true;
  });
  useShortcut("dictate", (event) => {
    if (hasBlockingOverlay() || !requestDictation()) return false;
    event.preventDefault();
    return true;
  });
  useShortcut(
    "newChat",
    act(() => void navigateNewChat())
  );
  useShortcut("findInAllChats", (event) => {
    if (chatFindHostMounted() || hasBlockingOverlay()) return false;
    event.preventDefault();
    void navigateNewChat();
    const moved = useStore.getState();
    if (moved.workspace === null && moved.newChatOpen) requestChatFind("all");
    return true;
  });
  useShortcut(
    "goHome",
    act(() => void navigateHome())
  );
  useShortcut(
    "openAutomations",
    act(() => void navigateToPanel("automations"))
  );
  useShortcut(
    "openMemory",
    act(() => void navigateToPanel("memory"))
  );
  useShortcut("openSpace", (event, index) => {
    const state = useStore.getState();
    const space = state.spaces.overview?.spaces[index];
    if (!space) return false;
    event.preventDefault();
    void navigateToSpace(space.key);
    return true;
  });
  useShortcut(
    "openSettings",
    act(() => openPanel({ panel: "settings", tab: null }))
  );
  useShortcut("historyBack", (event) => {
    if (hasBlockingOverlay()) return false;
    event.preventDefault();
    void goBack();
    return true;
  });
  useShortcut("historyForward", (event) => {
    if (hasBlockingOverlay()) return false;
    event.preventDefault();
    void goForward();
    return true;
  });
  useShortcut("shortcutsSheet", (event) => {
    if (hasBlockingOverlay() && !useViewStore.getState().shortcutsOpen) return false;
    event.preventDefault();
    useViewStore.getState().toggleShortcuts();
    return true;
  });

  useUnhandledKey((event) => {
    if (!redirectsTypingToComposer(event, document.activeElement)) return;
    const composer = document.getElementById("message-input");
    if (!composer) return;
    event.preventDefault();
    const state = useStore.getState();
    state.setDraft(selectDraft(state) + event.key);
    composer.focus();
    placeCaretAtEnd(composer);
  });
}
