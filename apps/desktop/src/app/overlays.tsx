import { Suspense } from "react";
import { MarkdownViewer } from "@/app/MarkdownViewer";
import { ShortcutsSheet } from "@/app/ShortcutsSheet";
import { NativePreview } from "@/app/shell/NativePreview";
import type { useNativePreview } from "@/app/shell/useNativePreview";
import type { ShellState } from "@/app/shell/useShellState";
import { AskHost } from "@/components/domain/AskHost";
import { WorkPeek } from "@/components/domain/work-peek/WorkPeek";
import { ErrorBoundary } from "@/components/ui/ErrorBoundary";
import { ModalScrim } from "@/components/ui/ModalScrim";
import { Toaster } from "@/components/ui/Toaster";
import { AgentChatPeek, ChatSearchPalette, RecipeEditorHost } from "@/features/chat";
import { CommandPalette } from "@/features/command-palette";
import { FeedbackPanel, ProblemReport } from "@/features/feedback";
import { DeveloperPanel } from "@/features/inspect";
import { TourHost } from "@/features/onboarding";
import { FirstSpaceGate } from "@/features/sessions";
import { ProcessesModal } from "@/features/processes";
import { TaskPeek } from "@/features/work";
import { SpacePanelHost } from "@/features/spaces";
import { SettingsModal } from "@/app/shell/settingsModal";
import { useTaskStore } from "@/stores/tasks";

export function ShellOverlays({
  shell,
  native
}: {
  readonly shell: ShellState;
  readonly native: ReturnType<typeof useNativePreview>;
}) {
  const taskPeekOpen = useTaskStore((state) => state.peekId !== null);
  return (
    <>
      {!shell.ownsRail && !taskPeekOpen && <AgentChatPeek />}
      {!shell.ownsRail && <TaskPeek />}
      {!shell.ownsRail && !taskPeekOpen && <WorkPeek />}
      {!shell.ownsRail && <SpacePanelHost />}
      <ErrorBoundary label="settings">
        <Suspense fallback={null}>
          <SettingsModal />
        </Suspense>
      </ErrorBoundary>
      <ProcessesModal />
      <CommandPalette />
      <ChatSearchPalette />
      <ModalScrim />
      <MarkdownViewer />
      <ShortcutsSheet />
      <RecipeEditorHost />
      <AskHost />
      <Toaster />
      <NativePreview native={native} />
      <FeedbackPanel />
      <ProblemReport />
      <DeveloperPanel />
      <TourHost />
      <FirstSpaceGate />
    </>
  );
}
