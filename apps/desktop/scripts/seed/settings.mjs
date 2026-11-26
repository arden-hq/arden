import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { engineRoot } from "../engine.mjs";
const AUTOMATIONS = [
  {
    name: "Morning briefing",
    prompt: "Read my calendar and unread mail and write a short briefing.",
    description: "A short briefing before the day starts.",
    triggers: [{ type: "time", schedule: { kind: "daily", at: "08:00", days: "weekdays" } }]
  },
  {
    name: "Weekly review",
    prompt: "Summarize what changed in each Space this week.",
    description: "Friday summary across Spaces.",
    triggers: [{ type: "time", schedule: { kind: "daily", at: "16:30", days: "fri" } }]
  },
  {
    name: "Receipts filer",
    prompt: "File new receipt emails into the Receipts folder.",
    description: "Keeps receipts out of the inbox.",
    triggers: [{ type: "count", every_n: 5 }],
    enabled: false
  },
  {
    name: "Inbox watcher",
    prompt: "Flag mail from the legal team and add a Task.",
    description: "Watches for legal replies.",
    triggers: [{ type: "idle", idle_minutes: 30 }]
  },
  {
    name: "Long brief",
    prompt: [
      "Collect the open questions from every Space and group them by owner.",
      "For each owner write one paragraph that says what is blocked and what would unblock it.",
      "Keep the tone plain and name the Space each question came from.",
      "After the paragraphs add a short list of the three questions that have waited longest.",
      "If a question was answered since the last run, say so and drop it from the list.",
      "Finish with one line that says how many questions are still open in total.",
      "Do not send anything to anyone; only write the summary into the run result.",
      "When the same question appears in two Spaces, mention it once and name both Spaces.",
      "Skip Spaces that have not changed since the previous run and say which ones were skipped.",
      "Never guess an owner: write unassigned when the Space does not say who owns the question."
    ].join("\n\n"),
    description: "A long set of instructions that needs Show all.",
    triggers: [{ type: "time", schedule: { kind: "daily", at: "09:30", days: "mon" } }]
  },
  {
    name: "Recruiter mail",
    prompt: "Tell me when a recruiter replies.",
    description: "Watches mail for recruiter replies.",
    triggers: [
      {
        type: "event",
        event_type: "email.received",
        run_only_if: {
          kind: "sentence",
          sentence: "a recruiter replied about one of my applications"
        },
        condition: { kind: "none" }
      }
    ]
  }
];

export async function seedAutomations(engine) {
  const { api } = engine;
  const { automationRequests } = await import(
    pathToFileURL(join(engineRoot(), "libs/protocol/dist/automations/index.js")).href
  );
  const made = [];
  for (const spec of AUTOMATIONS) {
    made.push(
      await api("POST", "/automations", {
        raw: automationRequests.create({
          chat: { kind: "own" },
          name: spec.name,
          prompt: spec.prompt,
          description: { kind: "manual", text: spec.description },
          model: { kind: "inherited" },
          history: "fresh",
          triggers: spec.triggers,
          enabled: spec.enabled ?? true,
          approval_mode: "ask",
          cooldown: { kind: "none" }
        })
      })
    );
  }
  return made;
}
