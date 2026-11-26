import { inlineLabel } from "@/lib/markdown/inlineMarkup";
import { formatRelativeFromNow } from "@/lib/format/format";
import { lastCompletedLine } from "@/domain/automation/agentRun";
import { automationScheduleLabel } from "@/domain/automation/automationLabels";
import {
  AUTOMATION_STATE_WORDS,
  automationState,
  type Automation
} from "@arden-hq/protocol/automations";
import { markdownLines } from "@arden-hq/protocol/chat";
import { countOf } from "@arden-hq/std/count";
import { AUTOMATION_STATE } from "@/lib/protocolValues/automations";

export function headline(markdown: string): string {
  const lines = markdownLines(markdown);
  const readable =
    lines.find((line) => {
      const words = inlineLabel(line);
      return words.includes(" ") && !/[/\\]|https?:/.test(words) && words.length >= 8;
    }) ??
    lines.find((line) => inlineLabel(line).includes(" ")) ??
    lines[0] ??
    "";
  return readable;
}

export function pausedLine(a: Automation): string {
  if (a.waiting_events > 0) return `paused, ${a.waiting_events} waiting`;
  const success = lastCompletedLine(a);
  return success ? `paused, ${success}` : "paused";
}

function firstSentence(text: string): string {
  const match = /^(.+?[.!?])(\s|$)/u.exec(text);
  return (match?.[1] ?? text).replace(/\.$/u, "");
}

export function outcomeLabel(automation: Automation): string {
  if (automation.pending_approvals !== null) {
    const count = automation.pending_approvals.count;
    return `${countOf(count, "request")} to review`;
  }
  const state = automationState(automation);
  if (state === AUTOMATION_STATE.askingConnection || state === AUTOMATION_STATE.askingApproval)
    return AUTOMATION_STATE_WORDS[state];
  if (state === AUTOMATION_STATE.running) return "running now";
  const success = lastCompletedLine(automation);
  const latest = automation.last_result
    ? firstSentence(headline(automation.last_result)) || null
    : null;
  if (state === AUTOMATION_STATE.failed) {
    const failed = latest ? `failed, ${latest}` : "failed";
    if (!automation.enabled) return success ? `paused, ${failed}, ${success}` : `paused, ${failed}`;
    return success ? `${failed}, ${success}` : failed;
  }
  if (state === AUTOMATION_STATE.blocked) {
    const when = automation.last_run_at
      ? `blocked ${formatRelativeFromNow(automation.last_run_at)}`
      : "blocked";
    const reason = latest?.replace(/^blocked:\s*/i, "");
    const blocked = reason ? `${when}, ${reason}` : when;
    return automation.enabled ? blocked : `paused, ${blocked}`;
  }
  if (!automation.enabled) return pausedLine(automation);
  if (state === AUTOMATION_STATE.cancelled) return success ? `cancelled, ${success}` : "cancelled";
  if (state === AUTOMATION_STATE.stopped) return success ? `stopped, ${success}` : "stopped";
  const ago = automation.last_run_at ? formatRelativeFromNow(automation.last_run_at) : null;
  if (latest && ago) return `${latest}, ${ago}`;
  if (latest) return latest;
  if (ago) return `ran ${ago}`;
  return automationScheduleLabel(automation);
}
