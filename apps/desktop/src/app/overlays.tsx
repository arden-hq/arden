import { Suspense } from "react";
import { MarkdownViewer } from "@/app/MarkdownViewer";
import { ShortcutsSheet } from "@/app/ShortcutsSheet";
import { NativePreview } from "@/app/shell/NativePreview";
import type { useNativePreview } from "@/app/shell/useNativePreview";
import { AskHost } from "@/components/domain/AskHost";
import { WorkPeek } from "@/components/domain/work-peek/WorkPeek";
import { ErrorBoundary } from "@/components/ui/ErrorBoundary";
import { ModalScrim } from "@/components/ui/ModalScrim";
import { Toaster } from "@/components/ui/Toaster";
import { AgentChatPeek } from "@/features/chat";
import { CommandPalette } from "@/features/command-palette";
import { FeedbackPanel, ProblemReport } from "@/features/feedback";
import { DeveloperPanel } from "@/features/inspect";
import { TourHost } from "@/features/onboarding";
import { TaskPeek } from "@/features/work";
import { SpacePanelHost } from "@/features/spaces";
import { SettingsModal } from "@/app/shell/settingsModal";
import { useTaskStore } from "@/stores/tasks";

export function ShellOverlays({
  ownsRail,
  native
}: {
  readonly ownsRail: boolean;
  readonly native: ReturnType<typeof useNativePreview>;
}): React.JSX.Element {
  const taskPeekOpen = useTaskStore((state) => state.peekId !== null);
  return (
    <>
      {!ownsRail && !taskPeekOpen && <AgentChatPeek />}
      {!ownsRail && <TaskPeek />}
      {!ownsRail && !taskPeekOpen && <WorkPeek />}
      {!ownsRail && <SpacePanelHost />}
      <ErrorBoundary label="settings">
        <Suspense fallback={null}>
          <SettingsModal />
        </Suspense>
      </ErrorBoundary>
      <CommandPalette />
      <ModalScrim />
      <MarkdownViewer />
      <ShortcutsSheet />
      <AskHost />
      <Toaster />
      <NativePreview native={native} />
      <FeedbackPanel />
      <ProblemReport />
      <DeveloperPanel />
      <TourHost />
    </>
  );
}
