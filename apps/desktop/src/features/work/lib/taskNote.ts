import { RESTART_INTERRUPTION } from "@arden-hq/protocol/chat";
import { TASK_BODY, type TaskBody } from "@arden-hq/protocol/spaces/work";
import { markdownTaskItems } from "@/lib/markdown/markdownTasks";

export interface TaskNote {
  readonly description: string | null;
  readonly stepsHeading: string | null;
  readonly steps: ReadonlyArray<{
    readonly index: number;
    readonly text: string;
    readonly done: boolean;
  }>;
  readonly more: string | null;
}
const NOTE_HEADING = /^\s*(?:#{1,6}\s+(.+?)\s*#*|\*\*(.+?)\*\*|__(.+?)__)\s*:?\s*$/;
export const taskBodyText = (body: TaskBody): string | null =>
  body.kind === TASK_BODY.detailed ? body.text : null;

export function parseTaskNote(taskBody: TaskBody): TaskNote {
  const body = taskBodyText(taskBody);
  if (!body?.trim()) return { description: null, stepsHeading: null, steps: [], more: null };
  const lines = body.split("\n");
  const tasks = new Map(markdownTaskItems(body).map((task) => [task.line, task]));
  const steps: { index: number; text: string; done: boolean }[] = [];
  const description: string[] = [];
  const more: string[] = [];
  let past = false;
  for (const [index, line] of lines.entries()) {
    const step = tasks.get(index + 1);
    if (step) {
      steps.push(step);
      past = true;
      continue;
    }
    if (past) more.push(line);
    else description.push(line);
  }
  let stepsHeading: string | null = null;
  if (steps.length > 0) {
    while (description.at(-1)?.trim() === "") description.pop();
    const heading = description.at(-1)?.match(NOTE_HEADING);
    if (heading) {
      stepsHeading = (heading[1] ?? heading[2] ?? heading[3] ?? "").trim() || null;
      description.pop();
    }
  }
  const text = (parts: string[]) => {
    const joined = parts.join("\n").replace(/^(?:[ \t]*\r?\n)+|(?:\r?\n[ \t]*)+$/g, "");
    return joined.trim() ? joined : null;
  };
  return { description: text(description), stepsHeading, steps, more: text(more) };
}

export function unrepeatedRunWords(
  runWords: string | null | undefined,
  stopReason: string | null | undefined,
  cardText: string | undefined
): string | null {
  if (!runWords) return null;
  if (stopReason && runWords === RESTART_INTERRUPTION) return null;
  return runWords.trim() === cardText?.trim() ? null : runWords;
}
