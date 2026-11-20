import { INTERACTION_KIND, INTERACTION_SOURCE, ROLE } from "@arden-hq/std/message-vocabulary";
import { automationRecord } from "../setup/fixtures";
import type { Stage } from "../builder/stage";
import { spaceTask } from "../builder/world";
import { seedLifeSpace } from "./shared";

const LINE = "1 new bill: water, €38, due Oct 20. Added to Life’s tasks.";

export async function auto(s: Stage): Promise<void> {
  seedLifeSpace(s);
  const bills = {
    ...automationRecord({
      task_id: "auto-bills", name: "Bills watch", description: "Reads your mail each morning for new bills.", description_source: "manual",
      prompt: "Check my mail for new bills. Add each one as a task.", chat: { kind: "yours", session_id: "life-space", own_session_id: null }, history: "chat",
      triggers: [{ type: "time", at: "08:00", days: "daily" }], created_at: "2026-09-20T10:00:00.000Z",
      last_run_at: "2026-10-03T08:00:00.000Z", next_run_at: new Date(2026, 9, 4, 8, 0).toISOString(), recent_statuses: ["completed", "completed", "completed"], tool_scope: "read_only", tool_scope_label: "Read only"
    }),
    automation_ref: "bills-watch"
  };
  s.world.automations = [bills];
  await s.openSpace();
  await s.frame(900);

  s.world.automations = [{ ...bills, running_since: s.iso(), last_run_at: s.iso() }];
  s.daemon.emitGlobal({ type: "automation_progress", task_id: "auto-bills", status: "running" });
  await s.frame(1200);

  s.advance(42_000);
  const doneAt = s.iso();
  s.world.tasks = [...s.world.tasks, spaceTask("t-water", "Pay the water bill: €38, due Oct 20", { owner: "user", created_at: doneAt, updated_at: doneAt })];
  s.world.automations = [{ ...bills, running_since: null, last_run_at: doneAt, next_run_at: new Date(2026, 9, 5, 8, 0).toISOString(), last_result: LINE, recent_statuses: ["completed", "completed", "completed", "completed"] }];
  const arrival = "arrival:bills-1004";
  const report = s.admit("life-space", {
    message_id: arrival, client_id: arrival, content: "",
    role: ROLE.interaction, kind: INTERACTION_KIND.event, from: { source: INTERACTION_SOURCE.harness, id: "communication" },
    communication: { kind: "arrival", arrival: {
      event: "finished", arrival_id: "bills-1004", occurrence_key: "bills-watch:2026-10-04", source_run_id: "run-bills", source_session_ref: "bills-run~ref",
      destination_space_id: "life", destination_session_ref: "life-space~ref", source_sequence: 1, occurred_at: doneAt,
      payload_hash: "5f3c1b9e0a7d4c2e8b6f1a3d5c7e9b0a2c4e6f8a1b3d5c7e9f0a2b4c6d8e0f1a", line: LINE,
      door: { kind: "automation_run", label: "Bills watch", automation_ref: "bills-watch", run_id: "run-bills", session_ref: "bills-run~ref", href: "arden:session/bills-run~ref" }
    } }
  }, { run: { is_meta_run: true, interaction: { kind: INTERACTION_KIND.event, from: { source: INTERACTION_SOURCE.harness, id: "communication" }, content: "" } } });
  s.daemon.emitGlobal(
    { type: "task_visibility_changed", space_id: "life", item_id: "t-water" },
    { type: "work_changed", space_id: "life", item_id: "t-water", change: "status" },
    { type: "automation_finished", task_id: "auto-bills", purpose: "user_automation", result: LINE, outcome: "finished", error: null, run_id: "run-bills", run_session_id: "bills-run" }
  );
  await s.frame(600);
  await report.reply(`**Bills watch** found ${LINE}`);
  s.advance(300);
  report.finish();
  await s.frame(1800);

  s.world.automationRuns = [
    { id: 3, task_id: "auto-bills", chat_run_id: "run-bills", chat_session_id: "bills-run", context_mode: "fork", started_at: "2026-10-04T08:00:05.000Z", ended_at: doneAt, status: "completed", result: LINE, error: null, skipped: null },
    { id: 2, task_id: "auto-bills", chat_run_id: "run-bills-2", chat_session_id: "bills-run-2", context_mode: "fork", started_at: "2026-10-03T08:00:04.000Z", ended_at: "2026-10-03T08:00:39.000Z", status: "completed", result: "No new bills.", error: null, skipped: null },
    { id: 1, task_id: "auto-bills", chat_run_id: "run-bills-1", chat_session_id: "bills-run-1", context_mode: "fork", started_at: "2026-10-02T08:00:03.000Z", ended_at: "2026-10-02T08:00:51.000Z", status: "completed", result: "1 new bill: phone, €24, due Oct 9. Added to Life’s tasks.", error: null, skipped: null }
  ];
  await s.click("button.board-chat__panel-button");
  await s.frame(900);
  await s.click('[role="tab"][data-tab-value="automations"]');
  await s.frame(1400);
  await s.click("button.panel-row", "Bills watch");
  await s.frame(2600);
}
