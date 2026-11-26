import type { MenuAction, MenuEntry } from "@/lib/menu/model";
import type { Automation } from "@/api/types";
import { AUTOMATION_KIND } from "@/domain/automation/automationKinds";
import { manualRunAllowed } from "@/domain/automation/automationFacts";
import { askArden } from "@/actions/navigation";
import type { AutomationQuestion } from "@/domain/work/askArden";
import { copyLinkEntry } from "@/lib/menu/menuEntries";

export const AUTOMATION_QUESTIONS = [
  { question: "status", label: "Explain status" },
  { question: "runs", label: "Review recent runs" },
  { question: "improvements", label: "Suggest improvements" }
] as const satisfies ReadonlyArray<{ question: AutomationQuestion; label: string }>;

export interface AutomationMenuHandlers {
  readonly open?: () => void;
  readonly openChannel: (sessionId: string) => void;
  readonly runNow: () => void;
  readonly stop: () => void;
  readonly duplicate: () => void;
  readonly toggle: () => void;
  readonly delete: () => void;
}

export function automationMenuEntries({
  automation,
  channelSessionId,
  mutable,
  stoppable,
  runBlocked,
  handlers,
  local = []
}: {
  automation: Automation;
  channelSessionId: string | null;
  mutable: boolean;
  stoppable: boolean;
  runBlocked: boolean;
  handlers: AutomationMenuHandlers;
  local?: readonly MenuAction[];
}): MenuEntry[] {
  const ref = automation.automation_ref ?? null;
  return [
    ...(handlers.open ? [{ id: "open", label: "Open", run: handlers.open }] : []),
    ...(channelSessionId !== null && automation.kind === AUTOMATION_KIND.user
      ? [
          {
            id: "open-channel",
            label: "Open chat",
            run: () => handlers.openChannel(channelSessionId)
          }
        ]
      : []),
    ...(ref !== null
      ? [
          {
            id: "ask",
            label: "Ask Arden",
            children: AUTOMATION_QUESTIONS.map(({ question, label }) => ({
              id: `ask:${question}`,
              label,
              run: () =>
                void askArden({
                  kind: "automation",
                  automationRef: ref,
                  name: automation.name,
                  question
                })
            }))
          },
          { id: "divider:copy", type: "separator" as const },
          copyLinkEntry({ kind: "automation", automation_ref: ref })
        ]
      : []),
    { id: "divider:change", type: "separator" },
    ...runEntries(automation, { mutable, stoppable, runBlocked, handlers }),
    {
      id: "duplicate",
      label: "Duplicate",
      disabled: !mutable || automation.builtin,
      run: handlers.duplicate
    },
    {
      id: "toggle",
      label: automation.enabled ? "Pause" : "Resume",
      disabled: !mutable,
      run: handlers.toggle
    },
    ...local,
    ...(automation.builtin
      ? []
      : [
          { id: "divider:danger", type: "separator" as const },
          {
            id: "delete",
            label: "Delete",
            tone: "danger" as const,
            disabled: !mutable,
            run: handlers.delete
          }
        ])
  ];
}

function runEntries(
  automation: Automation,
  gates: {
    mutable: boolean;
    stoppable: boolean;
    runBlocked: boolean;
    handlers: AutomationMenuHandlers;
  }
): MenuEntry[] {
  if (gates.stoppable) return [{ id: "stop", label: "Stop", run: gates.handlers.stop }];
  if (!manualRunAllowed(automation)) return [];
  return [
    {
      id: "run-now",
      label: "Run now",
      disabled: !gates.mutable || gates.runBlocked,
      run: gates.handlers.runNow
    }
  ];
}
