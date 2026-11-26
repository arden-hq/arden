import { useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { formatDuration } from "@arden-hq/std/time";
import { openAgentChat } from "@/actions/agentChat";
import { closeWorkPeek, retryWorkPeek } from "@/actions/workPeek";
import { ChevronLeft } from "@/components/icons";
import { ListState } from "@/components/layout/ListState";
import { Section, SectionGroup, SurfaceBody, SurfaceHead } from "@/components/layout/Layout";
import { Button } from "@/components/ui/Button";
import { InlineError } from "@/components/ui/InlineError";
import { Skeleton } from "@/components/ui/Skeleton";
import { PeekSurface } from "@/components/workspace/PeekSurface";
import { useRetainedPeek } from "@/components/workspace/useRetainedPeek";
import { peekChanges } from "@/domain/work/peekChanges";
import { WORK_PEEK_SHOWN, helperRefreshKey, peekHelpers, stepState } from "@/domain/work/workPeek";
import { useHelperSteps, useHelpersSteps } from "@/hooks/useHelperSteps";
import { elapsedSince, useTimeTicker } from "@/hooks/useTimeTicker";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import { selectAgentActivityRows } from "@/stores/background-agent-domain";
import {
  selectIsLatestRequest,
  selectPeekLoad,
  selectPeekRunning,
  selectPeekTurn,
  selectStepTurnId,
  selectTurnSpawnedChildIds,
  selectTurnSteps
} from "@/stores/work-peek";
import { useWorkingStripText } from "@/stores/working-strip-text";
import type { ActivityItem } from "@/stores/activity-types";
import type { TurnMeta } from "@/stores/message-types";
import type { WorkPeekState } from "@/stores/peek-types";
import { HelperBody, StepBody, type ResultAddress } from "./PeekDetail";
import { ChangeRows, HelperRows, StepRows } from "./PeekRows";
import { stepLabel } from "./stepLabel";

/** The first view, a helper's steps, or one step. A step opened from a helper names that helper. */
type View =
  | { readonly kind: "first" }
  | { readonly kind: "helper"; readonly child: string }
  | { readonly kind: "step"; readonly id: string; readonly child: string | null };

const FIRST: View = { kind: "first" };

export function WorkPeek(): React.JSX.Element | null {
  const peek = useStore((state) => state.workPeek);
  const currentSessionId = useStore((state) => state.currentSessionId);
  const { shown, onExited } = useRetainedPeek(peek);
  // After navigating away the peek stays for its exit, but its selectors would read the new chat.
  return shown && shown.sessionId === currentSessionId ? (
    <PeekTurn
      key={[shown.sessionId, shown.turnId, shown.replyId].join(":")}
      peek={shown}
      open={peek !== null}
      onExited={onExited}
    />
  ) : null;
}

function PeekTurn({
  peek,
  open,
  onExited
}: {
  readonly peek: WorkPeekState;
  readonly open: boolean;
  readonly onExited: () => void;
}) {
  const { sessionId, turnId } = peek;
  const [view, setView] = useState<View>(FIRST);
  const steps = useStore(useShallow((state) => selectTurnSteps(state, peek)));
  const turn = useStore(useShallow((state) => selectPeekTurn(state, peek)));
  const load = useStore((state) => selectPeekLoad(state, peek));
  const rows = useStore(selectAgentActivityRows);
  const spawned = useStore(useShallow((state) => selectTurnSpawnedChildIds(state, peek)));
  const latest = useStore((state) => selectIsLatestRequest(state, peek));
  const helpers = peekHelpers({
    rows,
    sessionId,
    spawnedChildIds: spawned,
    latestTurn: latest
  });
  // The chat's live line, while this turn runs and neither a step nor a helper of its own is
  // working: the model is thinking, so the first view says what the chat says, not nothing.
  const running = useStore((state) => selectPeekRunning(state, peek));
  const runId = useStore((state) => state.currentRunId);
  const said = useWorkingStripText({ sessionId, runId });
  const stepLive = steps.some((item) => {
    const state = stepState(item);
    return state === "running" || state === "waiting";
  });
  const live = running && !stepLive && helpers.working.length === 0 ? (said ?? null) : null;
  const child = view.kind === "first" ? null : view.child;
  // A peek can hold steps of several runs; a step's stored result is read from its own run.
  const ownStep = view.kind === "step" && view.child === null ? view.id : null;
  const stepTurnId = useStore((state) =>
    ownStep === null ? undefined : selectStepTurnId(state, ownStep)
  );
  const agent = Object.values(rows).find((row) => child !== null && row.childSessionId === child);
  const helper = useHelperSteps({
    childSessionId: child,
    refreshKey: agent === undefined ? "" : helperRefreshKey(agent)
  });
  const helperSteps = useHelpersSteps(
    [...helpers.working, ...helpers.finished].map((row) => ({
      childSessionId: row.childSessionId,
      refreshKey: helperRefreshKey(row)
    }))
  );
  const changes = peekChanges([...steps, ...helperSteps]);

  const found =
    view.kind === "step"
      ? (view.child === null ? steps : helper.steps).find((item) => item.id === view.id)
      : undefined;
  // A step that left the list (its turn was reloaded, its helper refetched) goes back to where it was opened.
  let shown: View = view;
  if (view.kind === "step" && found === undefined)
    shown = view.child === null ? FIRST : { kind: "helper", child: view.child };
  const toFirst = () => setView(FIRST);
  const openStep = (item: ActivityItem, from: string | null) =>
    setView({ kind: "step", id: item.id, child: from });

  let head: ReactNode;
  let body: ReactNode;
  if (shown.kind === "step" && found !== undefined) {
    const from = shown.child;
    head = (
      <SurfaceHead
        back={
          <BackButton
            onBack={from === null ? toFirst : () => setView({ kind: "helper", child: from })}
          />
        }
        title={stepLabel(found)}
        onClose={closeWorkPeek}
      />
    );
    let origin: ResultAddress | null = { sessionId, turnId: stepTurnId ?? turnId };
    if (from !== null)
      origin = helper.turnId === null ? null : { sessionId: from, turnId: helper.turnId };
    body = <StepBody key={found.id} item={found} origin={origin} />;
  } else if (shown.kind === "helper") {
    const from = shown.child;
    head = (
      <SurfaceHead
        back={<BackButton onBack={toFirst} />}
        title={agent?.command ?? ""}
        actions={
          agent !== undefined && (
            <Button size="xs" variant="ghost" onClick={() => openAgentChat(agent)}>
              Open chat
            </Button>
          )
        }
        onClose={closeWorkPeek}
      />
    );
    body =
      agent === undefined ? null : (
        <HelperBody agent={agent} steps={helper} onOpen={(item) => openStep(item, from)} />
      );
  } else {
    head = (
      <FirstHead
        turn={turn}
        waiting={steps.some((item) => stepState(item) === "waiting")}
        active={running || stepLive || helpers.working.length > 0}
      />
    );
    const work = (
      <>
        {steps.length === 0 && load === "loading" && (
          <ListState>
            <Skeleton height="6rem" />
          </ListState>
        )}
        {steps.length === 0 && load === "failed" && (
          <ListState>
            <InlineError onRetry={retryWorkPeek}>Couldn’t load the steps.</InlineError>
          </ListState>
        )}
        {(steps.length > 0 || live !== null) && (
          <StepRows
            steps={steps}
            cap={WORK_PEEK_SHOWN}
            live={live}
            onOpen={(item) => openStep(item, null)}
          />
        )}
        <HelperRows
          working={helpers.working}
          finished={helpers.finished}
          onOpen={(row) => {
            setView({ kind: "helper", child: row.childSessionId });
          }}
        />
      </>
    );
    body = (
      <SectionGroup>
        {changes.length > 0 ? (
          <>
            <Section label="Changed">
              <ChangeRows changes={changes} />
            </Section>
            <Section label="Steps">{work}</Section>
          </>
        ) : (
          work
        )}
      </SectionGroup>
    );
  }
  return (
    <div className="task-peek-host">
      <PeekSurface
        open={open}
        onClose={closeWorkPeek}
        onExited={onExited}
        layer="work-peek"
        ariaLabel="Steps"
        className="peek-ticket work-ticket absolute"
      >
        {head}
        <SurfaceBody kind="peek">{body}</SurfaceBody>
      </PeekSurface>
    </div>
  );
}

function BackButton({ onBack }: { readonly onBack: () => void }) {
  return (
    <Button iconOnly variant="ghost" aria-label="Back" title="Back" onClick={onBack}>
      <ChevronLeft size={ICON.SM} />
    </Button>
  );
}

/** The state word and the running time, so the head reads the same whatever the steps are. */
function FirstHead({
  turn,
  waiting,
  active
}: {
  readonly turn: TurnMeta | undefined;
  readonly waiting: boolean;
  /** Something in the peek still runs: a step, or a helper after Arden's own run ended. */
  readonly active: boolean;
}) {
  const endedAt = turn?.endedAt ?? null;
  // "Worked for" is said only when nothing below it still runs.
  const finished = turn !== undefined && endedAt !== null && !active;
  const now = useTimeTicker(finished ? null : 1_000);
  let time: string | undefined;
  if (turn !== undefined) {
    const ms = finished
      ? (turn.durationMs ?? endedAt - turn.startedAt)
      : elapsedSince(turn.startedAt, now);
    time = formatDuration(ms, { units: 2 });
  }
  let title = waiting ? "Waiting" : "Working";
  if (finished) title = `Worked for ${time}`;
  return <SurfaceHead title={title} meta={finished ? undefined : time} onClose={closeWorkPeek} />;
}
