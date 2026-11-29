import type { CreateAutomationInput } from "@arden-hq/protocol/automations";
import { Briefcase, FileSearch, GitPullRequest, Inbox, type ArdenIcon } from "@/components/icons";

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

const makeTemplate = (
  id: string,
  category: string,
  icon: ArdenIcon,
  name: string,
  blurb: string,
  desc: string,
  prompt: string,
  at: string,
  days: "weekdays" | "Mon" | "Fri"
): AutomationTemplate => ({
  id,
  category,
  icon,
  name,
  blurb,
  payload: {
    name,
    description: { kind: "manual", text: desc },
    prompt,
    history: "fresh",
    triggers: [{ type: "time", schedule: { kind: "daily", at, days } }]
  }
});

export const TEMPLATES: AutomationTemplate[] = [
  makeTemplate(
    "daily-standup",
    "Status reports",
    Briefcase,
    "Daily standup",
    "Open tasks, blockers, and what to ship today.",
    "Summarizes open work, blockers, and today’s highest-priority deliveries.",
    "Pull my open tasks and highlight blockers. Suggest the two or three things I should ship today, in priority order. Quote PR titles / numbers verbatim when relevant.",
    "09:00",
    "weekdays"
  ),
  makeTemplate(
    "weekly-pr",
    "Status reports",
    GitPullRequest,
    "Weekly PR summary",
    "Last week’s PRs grouped by teammate and theme.",
    "Groups last week’s pull requests by teammate, theme, and delivery risk.",
    "Summarize last week’s PRs by teammate and theme. Highlight risky merges or anything still in review. Use PR numbers / titles when available.",
    "09:00",
    "Mon"
  ),
  makeTemplate(
    "stale-sweep",
    "Cleanup",
    FileSearch,
    "Stale issues sweep",
    "Top 10 issues with no activity in 14+ days.",
    "Surfaces the most important issues that have gone quiet for two weeks.",
    "Find issues older than 14 days with no activity. Surface the top ten with brief context for why they may have stalled.",
    "16:00",
    "Fri"
  ),
  makeTemplate(
    "inbox-triage",
    "Inbox",
    Inbox,
    "Inbox triage",
    "Buckets unread email by priority.",
    "Sorts unread email into clear priority buckets for quick review.",
    "Triage my unread email since yesterday. Bucket by priority (urgent / today / this week / fyi). Quote the first sentence of each so I can scan fast.",
    "08:00",
    "weekdays"
  )
];
