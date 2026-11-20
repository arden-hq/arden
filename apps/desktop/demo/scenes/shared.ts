import { ROLE } from "@arden-hq/std/message-vocabulary";
import type { Stage } from "../builder/stage";

export function seedExchange(s: Stage, sessionId: string, user: string, reply: string, at: string): void {
  const log = s.daemon.log(sessionId);
  const turn = `u-${sessionId}`;
  const later = new Date(Date.parse(at) + 9000).toISOString();
  log.committed.push(
    { message_id: turn, role: ROLE.user, content: user, turn_id: turn, seq: log.committed.length + 1, created_at: at },
    { message_id: `a-${sessionId}`, role: ROLE.assistant, content: reply, turn_id: turn, seq: log.committed.length + 2, created_at: later, output_parts: [{ type: "text", text: reply, phase: "final_answer", source_index: 0 }] }
  );
}

export function seedLifeSpace(s: Stage): void {
  const asked = "2026-10-03T17:40:00.000Z";
  seedExchange(s, "life-space", "read my card statement when it arrives", "I’ll read it when it lands and tell you what’s new.", asked);
  s.world.tasks = s.world.tasks.map((task) =>
    task.item_id === "t-statement"
      ? { ...task, sources: [{ kind: "chat", session_id: "life-space", turn_id: "u-life-space", revision: null }], capture: { basis: "explicit", reason: "You asked to have it read when it arrives." }, created_at: asked, updated_at: asked }
      : task
  );
}
