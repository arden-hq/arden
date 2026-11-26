import { Briefcase, FileSearch, GitPullRequest, Inbox, type ArdenIcon } from "@/components/icons";
import type { CreateAutomationInput } from "@arden-hq/protocol/automations";

export type AutomationPreset = Pick<
  CreateAutomationInput,
  "name" | "description" | "prompt" | "history" | "triggers"
>;

export interface AutomationTemplate {
  id: string;
  category: string;
  icon: ArdenIcon;
  name: string;
  blurb: string;
  payload: AutomationPreset;
}

export const TEMPLATES: AutomationTemplate[] = [
  {
    id: "daily-standup",
    category: "Status reports",
    icon: Briefcase,
    name: "Daily standup",
    blurb: "Open tasks, blockers, and what to ship today.",
    payload: {
      name: "Daily standup",
      description: {
        kind: "manual",
        text: "Summarizes open work, blockers, and today’s highest-priority deliveries."
      },
      prompt:
        "Pull my open tasks and highlight blockers. Suggest the two or three things I should ship today, in priority order. Quote PR titles / numbers verbatim when relevant.",
      history: "fresh",
      triggers: [{ type: "time", schedule: { kind: "daily", at: "09:00", days: "weekdays" } }]
    }
  },
  {
    id: "weekly-pr",
    category: "Status reports",
    icon: GitPullRequest,
    name: "Weekly PR summary",
    blurb: "Last week’s PRs grouped by teammate and theme.",
    payload: {
      name: "Weekly PR summary",
      description: {
        kind: "manual",
        text: "Groups last week’s pull requests by teammate, theme, and delivery risk."
      },
      prompt:
        "Summarize last week’s PRs by teammate and theme. Highlight risky merges or anything still in review. Use PR numbers / titles when available.",
      history: "fresh",
      triggers: [{ type: "time", schedule: { kind: "daily", at: "09:00", days: "Mon" } }]
    }
  },
  {
    id: "stale-sweep",
    category: "Cleanup",
    icon: FileSearch,
    name: "Stale issues sweep",
    blurb: "Top 10 issues with no activity in 14+ days.",
    payload: {
      name: "Stale issues sweep",
      description: {
        kind: "manual",
        text: "Surfaces the most important issues that have gone quiet for two weeks."
      },
      prompt:
        "Find issues older than 14 days with no activity. Surface the top ten with brief context for why they may have stalled.",
      history: "fresh",
      triggers: [{ type: "time", schedule: { kind: "daily", at: "16:00", days: "Fri" } }]
    }
  },
  {
    id: "inbox-triage",
    category: "Inbox",
    icon: Inbox,
    name: "Inbox triage",
    blurb: "Buckets unread email by priority.",
    payload: {
      name: "Inbox triage",
      description: {
        kind: "manual",
        text: "Sorts unread email into clear priority buckets for quick review."
      },
      prompt:
        "Triage my unread email since yesterday. Bucket by priority (urgent / today / this week / fyi). Quote the first sentence of each so I can scan fast.",
      history: "fresh",
      triggers: [{ type: "time", schedule: { kind: "daily", at: "08:00", days: "weekdays" } }]
    }
  }
];
