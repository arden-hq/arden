import { useCallback, useMemo, useState } from "react";
import { useOpenLatestRun } from "@/features/automations/hooks/useOpenLatestRun";
import type { MenuEntry } from "@/lib/menu/model";
import { runMenuEntries } from "@/features/automations/components/automationDetailModel";
import type { AutomationRun } from "@/api/types";
import { type ContextMenuPosition } from "@/components/ui/ContextMenu";
import { reportActionFailure } from "@/lib/format/actionFailure";
import type { SessionListItem } from "@/api/types";
import { runChatSessionId } from "@/features/automations/lib/runFacts";

interface RunContextMenuState extends ContextMenuPosition {
  run: AutomationRun;
  runTitle: string;
}

export function useAutomationRunMenus({
  runs,
  sessions,
  mutable,
  onOpenRun,
  openRunChat,
  openLatestRun,
  onLatestRunConsumed,
  setMutationError
}: {
  runs: readonly AutomationRun[] | null;
  sessions: readonly SessionListItem[];
  mutable: boolean;
  onOpenRun: ((run: AutomationRun, runTitle: string) => void) | undefined;
  openRunChat: ((sessionId: string) => void) | undefined;
  openLatestRun: boolean;
  onLatestRunConsumed: (() => void) | undefined;
  setMutationError: (message: string) => void;
}): {
  runContextMenu: RunContextMenuState | null;
  closeRunContextMenu: () => void;
  runContextEntries: MenuEntry[];
  openRunContextMenu: (run: AutomationRun, runTitle: string, position: ContextMenuPosition) => void;
  openRunDestination: (run: AutomationRun, runTitle: string) => void;
} {
  const [runContextMenu, setRunContextMenu] = useState<RunContextMenuState | null>(null);
  const openRunContextMenu = useCallback(
    (run: AutomationRun, runTitle: string, position: ContextMenuPosition) => {
      if (!onOpenRun && !(runChatSessionId(run) && openRunChat)) return;
      setRunContextMenu({ run, runTitle, ...position });
    },
    [onOpenRun, openRunChat]
  );

  const openRunResult = useCallback(
    (run: AutomationRun, runTitle: string) => {
      onOpenRun?.(run, runTitle);
    },
    [onOpenRun]
  );

  const openRunDestination = useCallback(
    (run: AutomationRun, runTitle: string) => {
      const chatId = runChatSessionId(run);
      if (chatId !== null && openRunChat) {
        openRunChat(chatId);
        return;
      }
      openRunResult(run, runTitle);
    },
    [openRunChat, openRunResult]
  );

  useOpenLatestRun(runs, openLatestRun, onLatestRunConsumed, openRunDestination);

  const runContextEntries = useMemo<MenuEntry[]>(() => {
    if (!runContextMenu) return [];
    return runMenuEntries({
      run: runContextMenu.run,
      runTitle: runContextMenu.runTitle,
      sessions,
      mutable,
      onOpenRunChannel: openRunChat,
      onOpenResult: onOpenRun ? openRunResult : undefined,
      onStopFailed: (error) =>
        setMutationError(`Couldn’t stop this run. ${reportActionFailure("stop this run", error)}`)
    });
  }, [mutable, onOpenRun, openRunChat, openRunResult, runContextMenu, sessions, setMutationError]);
  return {
    runContextMenu,
    closeRunContextMenu: () => setRunContextMenu(null),
    runContextEntries,
    openRunContextMenu,
    openRunDestination
  };
}
