import { moduleState } from "@/lib/data/moduleState";

export interface AskQuestion {
  readonly title: string;
  readonly message: string;
  readonly confirmLabel: string;
  readonly tone?: "danger" | "primary";
}

interface TextQuestion {
  readonly title: string;
  readonly label: string;
  readonly initial: string;
  readonly confirmLabel: string;
}

export const PENDING_ASK_KIND = { text: "text", confirm: "confirm" } as const;

export type PendingAsk =
  | {
      readonly kind: typeof PENDING_ASK_KIND.confirm;
      readonly question: AskQuestion;
      readonly settle: (answer: boolean) => void;
    }
  | {
      readonly kind: typeof PENDING_ASK_KIND.text;
      readonly question: TextQuestion;
      readonly settle: (answer: string | null) => void;
    };

const state = moduleState(() => ({
  queue: [] as PendingAsk[],
  listeners: new Set<() => void>()
}));

function notify(): void {
  for (const listener of state().listeners) listener();
}

function enqueue(pending: PendingAsk): void {
  state().queue.push(pending);
  notify();
}

export function confirmWithOwner(question: AskQuestion): Promise<boolean> {
  return new Promise((resolve) => enqueue({ kind: "confirm", question, settle: resolve }));
}

export function askForText(question: TextQuestion): Promise<string | null> {
  return new Promise((resolve) =>
    enqueue({
      kind: "text",
      question,
      settle: (answer) => {
        const next = answer?.trim() ?? "";
        resolve(next === "" || next === question.initial.trim() ? null : next);
      }
    })
  );
}

export function currentAsk(): PendingAsk | null {
  return state().queue[0] ?? null;
}

export function subscribeAsk(listener: () => void): () => void {
  state().listeners.add(listener);
  return () => {
    state().listeners.delete(listener);
  };
}

export function answerAsk(answer: boolean | string | null): void {
  const pending = state().queue.shift();
  if (pending === undefined) return;
  if (pending.kind === PENDING_ASK_KIND.confirm) pending.settle(answer === true);
  else pending.settle(typeof answer === "string" ? answer : null);
  notify();
}
