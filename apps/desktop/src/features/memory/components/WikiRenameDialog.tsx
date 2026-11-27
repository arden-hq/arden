import { useRef, useState } from "react";
import { WikiPathSchema } from "@arden-hq/protocol/effect/wiki";
import { countOf } from "@arden-hq/std/count";
import { Result, Schema } from "effect";
import { Stack } from "@/components/layout/Layout";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Fact, FactList } from "@/components/ui/FactList";
import { InlineError } from "@/components/ui/InlineError";
import { Input } from "@/components/ui/Input";
import { useMutationState } from "@/hooks/useMutationState";
import { type WikiRenameAsk, type WikiRenameStep } from "@/features/memory/hooks/useWikiRename";
import { useFocusWhen } from "@/lib/react/useFocusWhen";

const RENAME_FORM_ID = "wiki-rename-form";

const REVIEW_ACTION = {
  current: { idle: "Rename", busy: "Renaming…" },
  changed: { idle: "Preview again", busy: "Checking…" }
} as const;

const decodePath = Schema.decodeUnknownResult(WikiPathSchema);

const PATH_PROBLEM: Readonly<Record<string, string>> = {
  "must be a normalized relative Markdown path":
    "The path must end in .md, like notes/plan.md, and can’t start with / or have an empty folder name.",
  "contains characters reserved by Wiki links": "The path can’t contain [ ] | or #.",
  "a nested README.md is a directory page": "Only the top folder can have a README.md page."
};

function pathProblem(path: string): string | null {
  const result = decodePath(path);
  if (Result.isSuccess(result)) return null;
  const reason = result.failure.message;
  return PATH_PROBLEM[reason] ?? `This path can’t be used: ${reason}.`;
}

function Arrow() {
  return (
    <span className="px-1 text-muted" aria-hidden>
      →
    </span>
  );
}

export function WikiRenameDialog({
  step,
  pending,
  error,
  onClose,
  onEdit,
  onPreview,
  onConfirm
}: {
  step: WikiRenameStep | null;
  pending: boolean;
  error: string | null;
  onClose: () => void;
  onEdit: () => void;
  onPreview: (ask: WikiRenameAsk) => void;
  onConfirm: (review: Extract<WikiRenameStep, { kind: "review" }>) => void;
}): React.JSX.Element | null {
  const [held, setHeld] = useState(step);
  const { error: validationError, fail: setValidationError } = useMutationState();
  if (step !== null && step !== held) {
    setHeld(step);
    setValidationError(null);
  }
  const shown = step ?? held;
  const titleRef = useRef<HTMLInputElement>(null);
  const pathRef = useRef<HTMLInputElement>(null);
  const actionRef = useRef<HTMLButtonElement>(null);

  useFocusWhen(
    step !== null && !pending,
    () =>
      (step?.kind === "edit" ? titleRef.current : actionRef.current)?.focus({
        preventScroll: true
      }),
    { restartOn: [step] }
  );

  if (shown === null) return null;
  const { ask } = shown;
  const review = shown.kind === "review" ? shown : null;

  return (
    <Dialog
      open={step !== null}
      onClose={onClose}
      size="md"
      disableEscape={pending}
      ariaLabel={`Rename ${ask.oldPath}`}
      header={{ title: "Rename page" }}
      footer={
        review ? (
          <>
            <Button variant="quiet" disabled={pending} onClick={onEdit}>
              Back
            </Button>
            <Button
              ref={actionRef}
              variant="primary"
              disabled={pending}
              onClick={() => (review.changed ? onPreview(ask) : onConfirm(review))}
            >
              {REVIEW_ACTION[review.changed ? "changed" : "current"][pending ? "busy" : "idle"]}
            </Button>
          </>
        ) : (
          <>
            <Button variant="quiet" disabled={pending} onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" form={RENAME_FORM_ID} disabled={pending}>
              {pending ? "Checking…" : "Preview rename"}
            </Button>
          </>
        )
      }
    >
      {review ? (
        <div data-wiki-rename-preview>
          <Stack gap="lg">
            <FactList>
              <Fact label="Title">
                {review.preview.plan.oldTitle} <Arrow /> {review.preview.plan.newTitle}
              </Fact>
              <Fact label="Path" kind="code">
                <code>{review.preview.plan.oldPath}</code> <Arrow />{" "}
                <code>{review.preview.plan.newPath}</code>
              </Fact>
              <Fact label="Links">
                {countOf(review.preview.plan.linkCount, "link")} on{" "}
                {countOf(review.preview.plan.pageCount, "page")}
              </Fact>
            </FactList>
            {review.changed && (
              <InlineError>
                Memory changed after this preview. Preview again to see what the rename changes now.
              </InlineError>
            )}
            {error && <InlineError>{error}</InlineError>}
          </Stack>
        </div>
      ) : (
        <form
          key={ask.pageId}
          id={RENAME_FORM_ID}
          data-wiki-rename-draft
          onSubmit={(event) => {
            event.preventDefault();
            const values = new FormData(event.currentTarget);
            const newTitle = String(values.get("title") ?? "").trim();
            const newPath = String(values.get("path") ?? "").trim();
            const problem =
              newPath.toLowerCase() === ask.oldPath.toLowerCase()
                ? "Choose a new path."
                : pathProblem(newPath);
            if (problem !== null) {
              setValidationError(problem);
              pathRef.current?.focus({ preventScroll: true });
              return;
            }
            setValidationError(null);
            onPreview({ ...ask, newPath, newTitle });
          }}
        >
          <Stack gap="lg">
            <Input
              label="New title"
              ref={titleRef}
              name="title"
              defaultValue={ask.newTitle}
              disabled={pending}
              required
            />
            <Input
              label="New path"
              ref={pathRef}
              name="path"
              defaultValue={ask.newPath}
              spellCheck={false}
              disabled={pending}
              required
              aria-invalid={validationError ? true : undefined}
              aria-describedby={(validationError ?? error) ? "wiki-rename-validation" : undefined}
              onInput={() => setValidationError(null)}
            />
            <p className="max-w-[65ch] my-0 text-muted text-[length:var(--text-body)] leading-[var(--leading-body)] [&_code]:text-ink [&_code]:[font:var(--type-code-meta)]">
              Current path: <code>{ask.oldPath}</code>
            </p>
            {(validationError ?? error) && (
              <InlineError id="wiki-rename-validation">{validationError ?? error}</InlineError>
            )}
          </Stack>
        </form>
      )}
    </Dialog>
  );
}
