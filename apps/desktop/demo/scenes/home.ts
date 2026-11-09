import type { Stage } from "../builder/stage";

export async function home(s: Stage): Promise<void> {
  s.world.letter = { ...s.world.letter, generation: "running" };
  s.world.questions = [{
    question_id: "q-signin", run_id: "run-signin", turn_id: "turn-signin", session_id: "life-security", destination_session_id: "life-security",
    context: { origin: { kind: "chat", session_id: "life-security", turn_id: "turn-signin" }, task: null },
    content: { prompt: "Is the new Mac sign-in yours?", detail: null, choices: [{ id: "yes", label: "Yes, it was me" }, { id: "no", label: "No" }] },
    status: "open", resolution: null, continuation: null, focus_choice: null, permission_offer: null, continuity_revision: null, created_at: "2026-10-04T07:58:00.000Z"
  }];
  await s.openHome();
  await s.frame(1800);
  s.advance(40_000);
  s.world.letter = { ...s.world.letter, generation: "idle" };
  await s.refocus();
  await s.frame(2400, 2500);
}
