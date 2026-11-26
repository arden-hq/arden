import { WORDS_RULE_REPLACES } from "@arden-hq/protocol/permissions";
import { useState, type FormEvent } from "react";
import { useMutationState } from "@/hooks/useMutationState";
import type {
  PermissionRuleItem,
  PermissionRuleList,
  PermissionWordsCompiled
} from "@arden-hq/protocol/permissions";
import { RULE_DECISION_WORD } from "@arden-hq/protocol/permissions";
import { compileRuleWords, saveWordsRule } from "@/api/permissions";
import { InlineError } from "@/components/ui/InlineError";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { ruleSentence, ruleText } from "@/domain/approval/ruleSentence";
import "./rules.css";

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
            <Button variant="primary" type="submit" form="words-rule" disabled={busy}>
              Read
            </Button>
          </>
        ) : (
          <>
            <Button variant="quiet" onClick={() => setCompiled(undefined)}>
              Edit words
            </Button>
            <Button variant="primary" disabled={busy} onClick={() => void save()}>
              Save rule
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
            placeholder="Sending an email"
            value={text}
            error={error ?? undefined}
            onChange={(event) => setText(event.target.value)}
          />
        </form>
      ) : (
        <div className="rule-pick">
          {error !== null && <InlineError>{error}</InlineError>}
          <div className="row-list" role="list" aria-label="What Arden will hold to">
            {compiled.rules.map((rule, index) => (
              <p key={index} className="text-sm" role="listitem">
                {RULE_DECISION_WORD[rule.decision]}: {ruleText(ruleSentence(rule.shown))}
              </p>
            ))}
            {compiled.dropped.map((reason) => (
              <p key={reason} className="text-xs text-muted">
                Not a rule: {reason}
              </p>
            ))}
          </div>
        </div>
      )}
    </Dialog>
  );
}
