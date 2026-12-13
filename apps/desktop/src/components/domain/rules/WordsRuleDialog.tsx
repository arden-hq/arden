import {
  guidanceDetail,
  RULE_DECISION_WORD,
  WORDS_RULE_REPLACES
} from "@arden-hq/protocol/permissions";
import { useState, type FormEvent } from "react";
import { useMutationState } from "@/hooks/useMutationState";
import type {
  PermissionRuleItem,
  PermissionRuleList,
  PermissionWordsCompiled
} from "@arden-hq/protocol/permissions";
import { compileRuleWords, saveWordsRule } from "@/api/permissions";
import { Stack } from "@/components/layout/Layout";
import { Text } from "@/components/layout/Text";
import { InlineError } from "@/components/ui/InlineError";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { ruleSentence, ruleText } from "@/domain/approval/ruleSentence";

export function WordsRuleDialog({
  open,
  list,
  initial,
  replaces,
  onClose,
  onSaved
}: {
  open: boolean;
  list: PermissionRuleList;
  initial?: string;
  replaces?: string;
  onClose: () => void;
  onSaved: (rules: PermissionRuleItem[]) => void;
}): React.JSX.Element {
  const [text, setText] = useState(initial ?? "");
  const [compiled, setCompiled] = useState<PermissionWordsCompiled>();
  const { busy, error, run } = useMutationState();

  const read = async () => {
    const words = text.trim();
    if (words === "" || busy) return;
    await run(
      async () => setCompiled(await compileRuleWords(words, list)),
      () => "Couldn’t read those words. Try again."
    );
  };
  const save = async () => {
    if (compiled === undefined || busy) return;
    await run(
      async () => {
        const next = await saveWordsRule({
          list,
          text: text.trim(),
          decision: compiled.decision,
          rules: compiled.rules.map(({ decision, subject }) => ({ decision, subject })),
          replaces:
            replaces === undefined
              ? { kind: WORDS_RULE_REPLACES.nothing }
              : { kind: WORDS_RULE_REPLACES.rule, rule_id: replaces }
        });
        onSaved(next);
        onClose();
      },
      () => "Couldn’t save it. Try again."
    );
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="sm"
      header={{ title: "Rule in your words" }}
      ariaLabel="Rule in your words"
      footer={
        compiled === undefined ? (
          <>
            <Button variant="quiet" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="primary"
              type="submit"
              form="words-rule"
              disabled={busy || text.trim() === ""}
            >
              Preview rule
            </Button>
          </>
        ) : (
          <>
            <Button variant="quiet" onClick={() => setCompiled(undefined)}>
              Edit words
            </Button>
            <Button variant="primary" disabled={busy} onClick={() => void save()}>
              {compiled.rules.length === 0 ? "Save guidance" : "Save rule"}
            </Button>
          </>
        )
      }
    >
      {compiled === undefined ? (
        <form
          id="words-rule"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            void read();
          }}
        >
          <Input
            autoFocus
            aria-label="Rule in your words"
            placeholder="Ask before sending email"
            maxLength={2000}
            disabled={busy}
            value={text}
            error={error ?? undefined}
            onChange={(event) => setText(event.target.value)}
          />
        </form>
      ) : (
        <Stack gap="sm">
          <Text size="body" tone="ink">
            {text.trim()}
          </Text>
          {error !== null && <InlineError>{error}</InlineError>}
          {compiled.rules.length > 0 ? (
            <Stack gap="sm">
              <Text size="meta" tone="muted">
                Applies in every mode. Stricter rules still win.
              </Text>
              {compiled.rules.map((rule) => (
                <Text key={JSON.stringify(rule.subject)} size="label" tone="ink">
                  {RULE_DECISION_WORD[rule.decision]} {ruleText(ruleSentence(rule.shown))}
                </Text>
              ))}
            </Stack>
          ) : (
            <Text size="detail" tone="muted">
              {guidanceDetail(compiled.decision)}
            </Text>
          )}
          {compiled.dropped.map((reason) => (
            <Text key={reason} size="meta" tone="bad">
              {reason}
            </Text>
          ))}
        </Stack>
      )}
    </Dialog>
  );
}
