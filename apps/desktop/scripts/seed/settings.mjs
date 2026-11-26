const AUTOMATIONS = [
  {
    name: "Morning briefing",
    prompt: "Read my calendar and unread mail and write a short briefing.",
    description: "A short briefing before the day starts.",
    triggers: [{ type: "time", at: "08:00", days: "weekdays" }]
  },
  {
    name: "Weekly review",
    prompt: "Summarize what changed in each Space this week.",
    description: "Friday summary across Spaces.",
    triggers: [{ type: "time", at: "16:30", days: "fri" }]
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
    triggers: [{ type: "time", at: "09:30", days: "mon" }]
  },
  {
    name: "Recruiter mail",
    prompt: "Tell me when a recruiter replies.",
    description: "Watches mail for recruiter replies.",
    triggers: [
      {
        type: "event",
        event_type: "email.received",
        run_only_if: "a recruiter replied about one of my applications"
      }
    ]
  }
];

export async function seedAutomations(engine) {
  const { api } = engine;
  const made = [];
  for (const [index, spec] of AUTOMATIONS.entries()) {
    made.push(
      await api("POST", "/automations", {
        name: spec.name,
        prompt: spec.prompt,
        description: spec.description,
        history: "fresh",
        triggers: spec.triggers,
        enabled: spec.enabled ?? true,
        approval_mode: "ask",
        idempotency_key: `5eed0000-0000-4000-8000-00000000000${index + 1}`,
        idempotency_scope: "global"
      })
    );
  }
  return made;
}
