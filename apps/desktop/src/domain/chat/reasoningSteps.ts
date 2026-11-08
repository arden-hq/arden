export interface ReasoningStep {
  label: string | null;
  body: string;
}

const STEP_LABEL = /(?:^|\n)[ \t]*\*\*([^*\n]+?)\*\*[ \t]*/g;
const PARTIAL_LABEL = /(?:^|\n)[ \t]*\*\*([^*\n]*)$/;
const BODY_PLACEHOLDER = /^<!--\s*-->$/;
const GLUED_LABEL = /(?<=[^\n])(\*\*[^*\n]+\*\*)(?=\n|$)/g;

let lastInput: string | null = null;
let lastSteps: ReasoningStep[] = [];

export function parseReasoningSteps(rawContent: string): ReasoningStep[] {
  if (rawContent === lastInput) return lastSteps;
  const steps = parseReasoningStepsUncached(rawContent);
  lastInput = rawContent;
  lastSteps = Object.freeze(steps) as ReasoningStep[];
  return lastSteps;
}

function parseReasoningStepsUncached(rawContent: string): ReasoningStep[] {
  const content = rawContent.replace(GLUED_LABEL, "\n\n$1");
  const pattern = new RegExp(STEP_LABEL.source, "g");
  const steps: ReasoningStep[] = [];
  let label: string | null = null;
  let cursor = 0;

  const push = (stepLabel: string | null, rawBody: string) => {
    const body = BODY_PLACEHOLDER.test(rawBody) ? "" : rawBody;
    if (stepLabel !== null || body) steps.push({ label: stepLabel, body });
  };

  for (let match = pattern.exec(content); match; match = pattern.exec(content)) {
    push(label, content.slice(cursor, match.index).trim());
    label = match[1]?.trim() ?? null;
    cursor = pattern.lastIndex;
  }

  let tail = content.slice(cursor);
  const partial = PARTIAL_LABEL.exec(tail);
  if (partial) tail = tail.slice(0, partial.index);
  push(label, tail.trim());
  if (partial) steps.push({ label: partial[1] ?? null, body: "" });
  return steps;
}
