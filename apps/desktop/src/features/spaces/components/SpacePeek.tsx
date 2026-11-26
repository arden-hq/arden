import { useMemo, useState } from "react";
import { useStore } from "@/stores";
import { selectSpaceWritable } from "@/stores/session-space";
import type { SpaceDetail } from "@arden-hq/protocol/spaces";
import { NestedViews } from "@/components/ui/NestedViews";
import { SurfaceBody, SurfaceHead } from "@/components/layout/Layout";
import { Links } from "@/components/layout/Links";
import { createTabs } from "@/components/ui/Tabs";
import { PeekSurface } from "@/components/workspace/PeekSurface";
import { Button } from "@/components/ui/Button";
import { ArrowLeft } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import { byState } from "@/domain/work/workState";
import { readStoredText, writeStoredText } from "@/lib/data/storage";
import { useSessionPageOnOpen } from "@/stores/session-pages";
import { SpaceTasksList } from "./SpaceActions";
import { SpaceAutomationsList } from "./SpaceAutomationsList";
import { SpaceChatsList } from "./SpaceChatsList";
import { SpaceInstructions } from "./SpaceInstructions";
import { SpaceMemory } from "./SpaceMemory";
import { SpaceMutationContext } from "./SpaceMutationContext";
import { SpaceRules } from "./SpaceSetup";
import { useSpaceLinks } from "./useSpaceLinks";
import { SpaceLoadState } from "./SpaceLoadState";
import { SPACE_TASK_STATUS } from "@/lib/protocolValues/spaces";
import { LOAD_PHASE } from "@/lib/data/loadView";

const SPACE_TAB = {
  general: "general",
  chats: "chats",
  tasks: "tasks",
  automations: "automations"
} as const;
type SpaceTab = (typeof SPACE_TAB)[keyof typeof SPACE_TAB];
const SPACE_TABS: readonly SpaceTab[] = Object.values(SPACE_TAB);
const { Tabs: SpaceTabs, Tab: SpaceTabItem } = createTabs<SpaceTab>();
const tabKey = (spaceKey: string) => `arden.desktop.space.${spaceKey}.tab`;
const storedTab = (spaceKey: string): SpaceTab =>
  SPACE_TABS.find((tab) => tab === readStoredText(tabKey(spaceKey))) ?? "general";

export function SpacePeek({
  spaceKey,
  name,
  open,
  onClose
}: {
  spaceKey: string;
  name: string;
  open: boolean;
  onClose: () => void;
}): React.JSX.Element {
  useSessionPageOnOpen(`space:${spaceKey}`, open);
  const detail = useStore((s) => s.spaces.detailByKey[spaceKey]);
  const failed = useStore(
    (s) => (s.spaces.detailPhaseByKey[spaceKey] ?? "idle") === LOAD_PHASE.error
  );
  const mutable = useStore((s) => selectSpaceWritable(s, spaceKey));
  const [picked, setPicked] = useState<{ key: string; tab: SpaceTab } | null>(null);
  const tab = picked?.key === spaceKey ? picked.tab : storedTab(spaceKey);
  const pick = (next: SpaceTab) => {
    setPicked({ key: spaceKey, tab: next });
    writeStoredText(tabKey(spaceKey), next);
  };
  const RulesHead = useMemo(
    () =>
      function RulesHead({ back }: { readonly back: () => void }) {
        return <SpaceViewHead title="Space rules" back={back} onClose={onClose} />;
      },
    [onClose]
  );
  return (
    <PeekSurface
      open={open}
      onClose={onClose}
      focusOnOpen
      ariaLabel={`${detail?.title ?? name} Space`}
      className="space-peek work-ticket absolute"
    >
      <SpaceMutationContext value={mutable}>
        <NestedViews
          kind="peek"
          views={[
            {
              id: "rules",
              title: "Space rules",
              kind: "peek",
              Head: RulesHead,
              render: () => <SpaceRules key={spaceKey} spaceKey={spaceKey} />
            }
          ]}
        >
          {(openView) => (
            <>
              <SurfaceHead
                nav={
                  <SpaceTabs value={tab} onChange={pick} variant="pill" label="Show">
                    <SpaceTabItem value="general">General</SpaceTabItem>
                    <SpaceTabItem value="chats">Chats</SpaceTabItem>
                    <SpaceTabItem value="tasks">Tasks</SpaceTabItem>
                    <SpaceTabItem value="automations">Automations</SpaceTabItem>
                  </SpaceTabs>
                }
                onClose={onClose}
                closeLabel="Close Space panel"
              />
              {detail ? (
                <SpaceTabBody
                  detail={detail}
                  tab={tab}
                  mutable={mutable}
                  onClose={onClose}
                  onOpenRules={() => openView("rules")}
                />
              ) : (
                <SurfaceBody>
                  <SpaceLoadState spaceKey={spaceKey} failed={failed} frame="inline" />
                </SurfaceBody>
              )}
            </>
          )}
        </NestedViews>
      </SpaceMutationContext>
    </PeekSurface>
  );
}

function SpaceTabBody({
  detail,
  tab,
  mutable,
  onClose,
  onOpenRules
}: {
  detail: SpaceDetail;
  tab: SpaceTab;
  mutable: boolean;
  onClose: () => void;
  onOpenRules: () => void;
}) {
  const { current, finished } = useMemo(() => {
    const tasks = detail.work.work_items.toSorted(byState);
    return {
      current: tasks.filter((item) => item.status === SPACE_TASK_STATUS.open),
      finished: tasks.filter((item) => item.status !== SPACE_TASK_STATUS.open)
    };
  }, [detail]);
  if (tab === SPACE_TAB.chats)
    return <SpaceChatsList detail={detail} mutable={mutable} onClose={onClose} />;
  if (tab === SPACE_TAB.tasks)
    return (
      <SpaceTasksList tasks={current} finished={finished} mutable={mutable} onClose={onClose} />
    );
  if (tab === SPACE_TAB.automations)
    return <SpaceAutomationsList detail={detail} onClose={onClose} />;
  return (
    <SurfaceBody>
      <SpaceInstructions key={detail.key} spaceKey={detail.key} />
      <SpaceMemory detail={detail} />
      <SpaceLinks detail={detail} onOpenRules={onOpenRules} />
    </SurfaceBody>
  );
}

function SpaceViewHead({
  title,
  back,
  onClose
}: {
  title: string;
  back: () => void;
  onClose: () => void;
}) {
  return (
    <SurfaceHead
      back={
        <Button iconOnly data-nested-back="" aria-label="Back" title="Back" onClick={back}>
          <ArrowLeft size={ICON.SM} aria-hidden />
        </Button>
      }
      title={title}
      onClose={onClose}
      closeLabel="Close Space panel"
    />
  );
}

function SpaceLinks({ detail, onOpenRules }: { detail: SpaceDetail; onOpenRules: () => void }) {
  return <Links links={useSpaceLinks(detail, onOpenRules)} />;
}
