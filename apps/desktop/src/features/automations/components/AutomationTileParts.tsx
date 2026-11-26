import { AUTOMATION_KIND } from "@/domain/automation/automationKinds";
import { upperFirst } from "@arden-hq/std/text";
import { type ReactNode } from "react";
import type { Automation } from "@/api/types";
import { Button } from "@/components/ui/Button";
import { GlanceActions, GlanceExtra, GlanceSub } from "@/components/layout/GlanceBoard";
import { InlineMarkup } from "@/components/ui/InlineMarkup";
import {
  dueLine,
  HEADLINE_WIDTH,
  runsLine,
  runningFor,
  triggerLine,
  type HomeTile
} from "@/features/automations/lib/home";
import { AUTOMATION_WAITING_ON } from "@/lib/protocolValues/automations";
import { automationChatId } from "@/domain/automation/automationFilters";
import {
  lastResultText,
  lastRunAt,
  manualRunAllowed,
  nextRunAt,
  waitingOn
} from "@/domain/automation/automationFacts";
import { lastCompletedLine } from "@/domain/automation/agentRun";
import { headline } from "@/domain/automation/automationOutcome";
import { formatRelativeFromNow } from "@/lib/format/format";
import { HOME_TAG, isBlocked, latestFailed } from "@/features/automations/lib/home";

export type TileLink = (a: Automation, label?: string, open?: () => void) => ReactNode;

function Headline({ markdown }: { markdown: string }) {
  return <InlineMarkup text={headline(markdown)} max={HEADLINE_WIDTH} />;
}

export function TileSub({
  tile,
  now,
  link,
  onOpenChannel,
  onOpenLatestRun
}: {
  tile: HomeTile;
  now: number;
  link: TileLink;
  onOpenChannel: (sessionId: string) => void;
  onOpenLatestRun: (taskId: string) => void;
}): ReactNode {
  const a = tile.automation;
  const chatId = automationChatId(a);
  switch (tile.tag) {
    case HOME_TAG.needs: {
      const request =
        waitingOn(a) === AUTOMATION_WAITING_ON.connection
          ? "connection required"
          : "approval required";
      return (
        <GlanceSub>
          {chatId === null ? "open to continue" : link(a, request, () => onOpenChannel(chatId))}
        </GlanceSub>
      );
    }
    case HOME_TAG.failing:
      return (
        <GlanceSub>
          {link(a, isBlocked(a) ? "the reason" : "the error", () => onOpenLatestRun(a.task_id))}
          {`, ${lastCompletedLine(a) ?? "no success yet"}`}
        </GlanceSub>
      );
    case HOME_TAG.next: {
      const due = nextRunAt(a);
      return (
        <GlanceSub title={triggerLine(a)}>{due === null ? null : dueLine(due, now)}</GlanceSub>
      );
    }
    case HOME_TAG.now:
      return (
        <GlanceSub>
          {chatId !== null && a.kind === AUTOMATION_KIND.user
            ? link(a, runningFor(a, now), () => onOpenChannel(chatId))
            : runningFor(a, now)}
        </GlanceSub>
      );
    case HOME_TAG.still:
      return <GlanceSub>never run</GlanceSub>;
    case HOME_TAG.new:
      return null;
  }
}

export function TileExtra({ tile, cols }: { tile: HomeTile; cols: number }): ReactNode {
  const a = tile.automation;
  const result = lastResultText(a);
  switch (tile.tag) {
    case HOME_TAG.failing:
      if (cols < 8) return null;
      return (
        <GlanceExtra>
          {a.recent_statuses.length ? <span>Last runs: {runsLine(a.recent_statuses)}</span> : null}
          {result !== null ? (
            <span>
              {isBlocked(a) ? null : "failed, "}
              <Headline markdown={result} />
            </span>
          ) : null}
          <span>{triggerLine(a)}</span>
        </GlanceExtra>
      );
    case HOME_TAG.next:
      if (cols < 6) return null;
      return (
        <GlanceExtra>
          {lastRunAt(a) !== null ? (
            <span>
              {upperFirst(lastCompletedLine(a) ?? "")}
              {result !== null && !latestFailed(a) ? (
                <>
                  {", "}
                  <Headline markdown={result} />
                </>
              ) : null}
            </span>
          ) : null}
          {latestFailed(a) ? (
            <span>
              Latest attempt failed
              {result !== null ? (
                <>
                  {", "}
                  <Headline markdown={result} />
                </>
              ) : null}
            </span>
          ) : null}
        </GlanceExtra>
      );
    case HOME_TAG.still: {
      if (cols < 6) return null;
      const due = nextRunAt(a);
      return (
        <GlanceExtra>
          <span>
            made {formatRelativeFromNow(a.created_at)}, {triggerLine(a)}
            {due === null ? "" : `, due ${formatRelativeFromNow(due)}`}
          </span>
        </GlanceExtra>
      );
    }
    case HOME_TAG.now:
      if (cols < 6) return null;
      return (
        <GlanceExtra>
          <span>
            {triggerLine(a)}
            {lastRunAt(a) === null ? "" : `, ${lastCompletedLine(a)}`}
          </span>
        </GlanceExtra>
      );
    case HOME_TAG.needs:
    case HOME_TAG.new:
      return null;
  }
}

export function TileActions({
  tile,
  onRunNow,
  onToggle
}: {
  tile: HomeTile;
  onRunNow: (automation: Automation) => void;
  onToggle: (automation: Automation) => void;
}): ReactNode {
  const a = tile.automation;
  switch (tile.tag) {
    case HOME_TAG.failing:
      return (
        <GlanceActions>
          {manualRunAllowed(a) && (
            <Button variant="primary" size="sm" onClick={() => onRunNow(a)}>
              Run now
            </Button>
          )}
          <Button size="sm" onClick={() => onToggle(a)}>
            {a.enabled ? "Pause automation" : "Resume automation"}
          </Button>
        </GlanceActions>
      );
    case HOME_TAG.next:
    case HOME_TAG.still:
      if (!manualRunAllowed(a)) return null;
      return (
        <GlanceActions>
          <Button size="sm" onClick={() => onRunNow(a)}>
            Run now
          </Button>
        </GlanceActions>
      );
    case HOME_TAG.needs:
    case HOME_TAG.new:
    case HOME_TAG.now:
      return null;
  }
}
