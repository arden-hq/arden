import { usePreview } from "@/components/domain/preview/usePreview";
import { LoadFailure } from "@/components/domain/LoadFailure";
import type { SpaceTask } from "@/api/spaces";
import { putInComposer } from "@/actions/composer";
import { Button } from "@/components/ui/Button";
import { Callout } from "@/components/ui/Callout";
import { ROW_LIST } from "@/components/ui/ListRow";
import { PanelRow } from "@/components/ui/PanelRows";
import { SurfaceBody } from "@/components/layout/Layout";
import { StatusMark } from "@/components/ui/StatusMark";
import { TaskStateGlyph } from "@/components/domain/TaskStateGlyph";
import { Plus } from "@/components/icons";
import { Disclosure } from "@/components/ui/Disclosure";
import { ICON } from "@/lib/theme/icons";
import { STATE_LABEL, stateOf, WORK_STATE } from "@/domain/work/workState";
import { RUN_PAGE, RUN_QUESTION_FILTER, RUN_QUESTION_STATE } from "@arden-hq/protocol/runs";
import { useQuestionScope } from "@/stores/questions";
import { useHeldForOutage } from "@/lib/desktop/serviceScreen";
import { useStore } from "@/stores";
import { openTaskPeek } from "@/stores/tasks";
import { LOAD_PHASE } from "@/lib/data/loadView";

function SpaceStatusFailure({ title, onRetry }: { title: string; onRetry: () => void }) {
  return (
    <div className="reading-column mb-2">
      <Callout
        tone="bad"
        title={title}
        action={
          <Button size="sm" onClick={onRetry}>
            Retry
          </Button>
        }
      />
    </div>
  );
}

export function SpaceHomeStatus({
  spaceKey,
  loaded,
  coldFailure,
  refreshFailed,
  onRetry
}: {
  spaceKey: string;
  loaded: boolean;
  coldFailure: boolean;
  refreshFailed: boolean;
  onRetry: () => void;
}): React.JSX.Element | null {
  const { phase, retry } = useQuestionScope({
    filter: { kind: RUN_QUESTION_FILTER.space, space_id: spaceKey },
    state: RUN_QUESTION_STATE.actionable,
    page: { kind: RUN_PAGE.first }
  });
  const spaceHeld = useHeldForOutage({ failed: coldFailure || refreshFailed, retry: onRetry });
  const questionsHeld = useHeldForOutage({ failed: phase === LOAD_PHASE.error, retry });

  if (!loaded) {
    return coldFailure && !spaceHeld ? (
      <SpaceStatusFailure title="Couldn’t load this Space" onRetry={onRetry} />
    ) : null;
  }
  return (
    <>
      {refreshFailed && !spaceHeld && (
        <SpaceStatusFailure title="Couldn’t update this Space." onRetry={onRetry} />
      )}
      {phase === LOAD_PHASE.error && !questionsHeld && (
        <LoadFailure kind="questions" onRetry={retry} />
      )}
    </>
  );
}

export function SpaceTasksList({
  tasks,
  finished,
  mutable,
  onClose
}: {
  tasks: readonly SpaceTask[];
  finished: readonly SpaceTask[];
  mutable: boolean;
  onClose: () => void;
}): React.JSX.Element {
  const rowOf = (item: SpaceTask) => (
    <li key={item.item_id}>
      <SpaceTaskRow
        item={item}
        onOpen={() => {
          onClose();
          openTaskPeek(item.item_id, item);
        }}
      />
    </li>
  );
  return (
    <SurfaceBody
      kind="list"
      label="Tasks"
      rows={tasks.map(rowOf)}
      end={
        <>
          {finished.length > 0 && (
            <li key="finished">
              <Disclosure label={`${finished.length} finished`} lazy>
                <ul className={ROW_LIST}>{finished.map(rowOf)}</ul>
              </Disclosure>
            </li>
          )}
          {mutable && <AddTaskRow onClose={onClose} />}
        </>
      }
    />
  );
}

function AddTaskRow({ onClose }: { readonly onClose: () => void }) {
  return (
    <li>
      <PanelRow
        as="button"
        quiet
        lead={<Plus size={ICON.SM} aria-hidden />}
        label="Add a Task"
        onClick={() => {
          onClose();
          putInComposer(useStore.getState().currentSessionId, "Start a Task to ", {
            answer: false
          });
        }}
      />
    </li>
  );
}

function SpaceTaskRow({ item, onOpen }: { readonly item: SpaceTask; readonly onOpen: () => void }) {
  const state = stateOf(item);
  const preview = usePreview(
    { kind: "task", id: item.item_id },
    { label: item.text, side: "inline" }
  );
  return (
    <>
      <PanelRow
        as="button"
        wrap
        lead={<TaskStateGlyph state={state} />}
        label={item.text}
        meta={
          state === WORK_STATE.needsYou || state === WORK_STATE.waiting ? (
            <StatusMark kind="word" tone="warn">
              {STATE_LABEL[state]}
            </StatusMark>
          ) : (
            state !== WORK_STATE.open && STATE_LABEL[state]
          )
        }
        bind={preview.triggerProps}
        onClick={onOpen}
      />
      {preview.card}
    </>
  );
}
