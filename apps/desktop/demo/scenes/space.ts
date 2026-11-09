import type { Stage } from "../builder/stage";
import { seedLifeSpace } from "./shared";

const RESULT = "Two charges are new: a €18 renewal for a photo app and a €4.99 in-app purchase. Everything else matches August.";

export async function space(s: Stage): Promise<void> {
  seedLifeSpace(s);
  const done = "2026-10-04T07:52:00.000Z";
  s.world.tasks = s.world.tasks.map((task) => (task.item_id === "t-statement" ? { ...task, status: "done", completed_at: done, updated_at: done, seq: 2 } : task));
  s.world.work = {
    events: [{ event_id: 1, space_id: "life", item_id: "t-statement", run_ref: "run-statement", event_type: "done", content: { kind: "result", text: RESULT }, source_refs: [], created_at: done }],
    results: [{ result_key: "res-statement", summary: RESULT, unseen: true, item_id: "t-statement", text: RESULT, created_at: done, source: { kind: "event", event_id: 1 } }],
    runs: [{ attempt_count: 1, item_id: "t-statement", session_id: "tw-statement", running: false, run_id: 1, chat_run_id: "run-statement", started_at: "2026-10-04T07:50:30.000Z", ended_at: done, result: RESULT }],
    attachments: [{ attachment_id: 1, space_id: "life", item_id: "t-statement", name: "September statement.pdf", media_type: "application/pdf", size: 184_320, created_by: "arden", created_at: "2026-10-04T07:50:40.000Z" }]
  };
  await s.openSpace();
  await s.frame(1600);
  await s.click("button.board-chat__panel-button");
  await s.frame(900);
  await s.click('[role="tab"][data-tab-value="tasks"]');
  await s.frame(900);
  await s.click("button.disclosure__head", "1 finished");
  await s.frame(1200);
  await s.click("button.panel-row", "Review the September card statement");
  await s.frame(2600);
}
