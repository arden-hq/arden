import { upperFirst } from "@arden-hq/std/text";
import { type ReactNode } from "react";
import type { Automation } from "@/api/types";
import { Button } from "@/components/ui/Button";
import { InlineMarkup } from "@/components/ui/InlineMarkup";
import {
  dueLine,
  HEADLINE_WIDTH,
  runsLine,
  runningFor,
  triggerLine,
  type HomeTile
} from "@/features/automations/lib/home";
import { lastCompletedLine } from "@/domain/automation/agentRun";
import { headline } from "@/domain/automation/automationOutcome";
import { formatRelativeFromNow } from "@/lib/format/format";
import "@/features/automations/components/automations-home.css";
import { HOME_TAG, isBlocked, latestFailed } from "@/features/automations/lib/home";

const WAITING_ON_CONNECTION = "connection";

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
  const chat = a.chat;
  switch (tile.tag) {
    case HOME_TAG.needs: {
      const request =
        a.waiting_on === WAITING_ON_CONNECTION ? "connection required" : "approval required";
      return (
        <span className="automation-home__sub">
          {chat ? link(a, request, () => onOpenChannel(chat.session_id)) : "open to continue"}
        </span>
      );
    }
    case HOME_TAG.failing:
      return (
        <span className="automation-home__sub">
          {link(a, isBlocked(a) ? "the reason" : "the error", () => onOpenLatestRun(a.task_id))}
          {`, ${lastCompletedLine(a) ?? "no success yet"}`}
        </span>
      );
    case HOME_TAG.next:
      return (
        <span className="automation-home__sub" title={triggerLine(a)}>
          {dueLine(a.next_run_at as string, now)}
        </span>
      );
    case HOME_TAG.now:
      return (
        <span className="automation-home__sub">
          {chat && a.system === null
            ? link(a, runningFor(a, now), () => onOpenChannel(chat.session_id))
            : runningFor(a, now)}
        </span>
      );
    case HOME_TAG.still:
      return <span className="automation-home__sub">never run</span>;
    case HOME_TAG.new:
      return null;
  }
}

export function TileExtra({ tile, cols }: { tile: HomeTile; cols: number }): ReactNode {
  const a = tile.automation;
  switch (tile.tag) {
    case HOME_TAG.failing:
      if (cols < 8) return null;
      return (
        <span className="automation-home__extra">
          {a.recent_statuses.length ? <span>Last runs: {runsLine(a.recent_statuses)}</span> : null}
          {a.last_result ? (
            <span>
              {isBlocked(a) ? null : "failed, "}
              <Headline markdown={a.last_result} />
            </span>
          ) : null}
          <span>{triggerLine(a)}</span>
        </span>
      );
    case HOME_TAG.next:
      if (cols < 6) return null;
      return (
        <span className="automation-home__extra">
          {a.last_run_at ? (
            <span>
              {upperFirst(lastCompletedLine(a) ?? "")}
              {a.last_result && !latestFailed(a) ? (
                <>
                  {", "}
                  <Headline markdown={a.last_result} />
                </>
              ) : null}
            </span>
          ) : null}
          {latestFailed(a) ? (
            <span>
              Latest attempt failed
              {a.last_result ? (
                <>
                  {", "}
                  <Headline markdown={a.last_result} />
                </>
              ) : null}
            </span>
          ) : null}
        </span>
      );
    case HOME_TAG.still:
      if (cols < 6) return null;
      return (
        <span className="automation-home__extra">
          <span>
            made {formatRelativeFromNow(a.created_at)}, {triggerLine(a)}
            {a.next_run_at ? `, due ${formatRelativeFromNow(a.next_run_at)}` : ""}
          </span>
        </span>
      );
    case HOME_TAG.now:
      if (cols < 6) return null;
      return (
        <span className="automation-home__extra">
          <span>
            {triggerLine(a)}
            {a.last_run_at ? `, ${lastCompletedLine(a)}` : ""}
          </span>
        </span>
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
        <span className="automation-home__actions" data-tile-actions>
          {a.manual_run && (
            <Button variant="primary" size="sm" onClick={() => onRunNow(a)}>
              Run now
            </Button>
          )}
          <Button size="sm" onClick={() => onToggle(a)}>
            {a.enabled ? "Pause automation" : "Resume automation"}
          </Button>
        </span>
      );
    case HOME_TAG.next:
    case HOME_TAG.still:
      if (!a.manual_run) return null;
      return (
        <span className="automation-home__actions" data-tile-actions>
          <Button size="sm" onClick={() => onRunNow(a)}>
            Run now
          </Button>
        </span>
      );
    case HOME_TAG.needs:
    case HOME_TAG.new:
    case HOME_TAG.now:
      return null;
  }
}
