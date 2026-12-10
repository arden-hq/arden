import { InlineError } from "@/components/ui/InlineError";

const LOAD_FAILURE_WORDS = {
  questions: "Couldn’t load questions.",
  tasks: "Couldn’t load linked Tasks.",
  spaceTasks: "Couldn’t load Tasks.",
  spaceTasksRefresh: "Couldn’t refresh Tasks."
} as const;

export type LoadFailureKind = keyof typeof LOAD_FAILURE_WORDS;

export function LoadFailure({
  kind,
  onRetry
}: {
  kind: LoadFailureKind;
  onRetry: () => void;
}): React.JSX.Element {
  return <InlineError onRetry={onRetry}>{LOAD_FAILURE_WORDS[kind]}</InlineError>;
}
