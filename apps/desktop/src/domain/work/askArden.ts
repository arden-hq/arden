import { appDestinationHref } from "@/lib/navigation/appDestination";
import { entityHref, referenceMarkdown } from "@/lib/navigation/entityReferences";

export type AutomationQuestion = "status" | "runs" | "improvements";

export type AskArdenContext =
  | {
      readonly kind: "usage";
      readonly since: string;
      readonly throughDay: string;
      readonly days: number;
      readonly groupBy: "source" | "model" | "kind";
      readonly metric: "total" | "uncached" | "output";
    }
  | {
      readonly kind: "automations";
      readonly question: AutomationQuestion;
    }
  | {
      readonly kind: "automation";
      readonly question: AutomationQuestion;
      readonly automationRef: string;
      readonly name: string;
    };

export function askArdenPrompt(context: AskArdenContext): string {
  switch (context.kind) {
    case "usage":
      return `Help me understand this [usage](${appDestinationHref({ kind: "settings", tab: "usage" })}) and suggest ways to reduce it.\n\n${context.since} through ${context.throughDay} (UTC), ${context.days} day(s), grouped by ${context.groupBy}, showing ${context.metric} tokens.`;
    case "automations":
      return ALL_AUTOMATION_QUESTIONS[context.question].replace(
        "my automations",
        `my [automations](${appDestinationHref({ kind: "automation", automation_ref: undefined })})`
      );
    case "automation":
      return AUTOMATION_QUESTIONS[context.question].replace(
        "this automation",
        referenceMarkdown({
          label: context.name,
          href: entityHref("automation", context.automationRef)
        })
      );
  }
}

const AUTOMATION_QUESTIONS: Record<AutomationQuestion, string> = {
  status: "Explain this automation’s current status and anything that needs my attention.",
  runs: "Review this automation’s recent runs and highlight anything that needs my attention.",
  improvements:
    "Suggest improvements to this automation based on its instructions, schedule, and recent runs."
};

const ALL_AUTOMATION_QUESTIONS: Record<AutomationQuestion, string> = {
  status: "Review all my automations and highlight anything that needs my attention.",
  runs: "Review recent runs across my automations and highlight useful outcomes or recurring problems.",
  improvements:
    "Suggest improvements across my automations, including possible overlap and unnecessary usage."
};

export function askArdenTitle(context: AskArdenContext): string {
  switch (context.kind) {
    case "usage":
      return "Review usage";
    case "automation":
      return `Review ${context.name}`;
    case "automations":
      return "Review automations";
  }
}
