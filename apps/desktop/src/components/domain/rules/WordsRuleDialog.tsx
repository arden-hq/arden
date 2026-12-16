import {
  PERMISSION_RULE_DECISION,
  RULE_DECISION_WORD,
  WORDS_RULE_REPLACES,
  type PermissionRuleDecision,
  type PermissionRuleItem,
  type PermissionRuleList
} from "@arden-hq/protocol/permissions";
import { useState, type FormEvent } from "react";
import { saveWordsRule } from "@/api/permissions";
import { Stack } from "@/components/layout/Layout";
import { Text } from "@/components/layout/Text";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { createTabs } from "@/components/ui/Tabs";
import { useMutationState } from "@/hooks/useMutationState";

const { Tabs } = createTabs<PermissionRuleDecision>();

const DECISION_OPTIONS: readonly { value: PermissionRuleDecision; label: string }[] = [
  { value: PERMISSION_RULE_DECISION.allow, label: RULE_DECISION_WORD.allow },
  { value: PERMISSION_RULE_DECISION.ask, label: RULE_DECISION_WORD.ask },
  { value: PERMISSION_RULE_DECISION.never, label: RULE_DECISION_WORD.never }
];

export function WordsRuleDialog({
  open,
  list,
  initial,
  decision: initialDecision = PERMISSION_RULE_DECISION.ask,
  replaces,
  onClose,
  onSaved
}: {
  open: boolean;
  list: PermissionRuleList;
  initial?: string;
  decision?: PermissionRuleDecision;
  replaces?: string;
  onClose: () => void;
  onSaved: (rules: PermissionRuleItem[]) => void;
}): React.JSX.Element {
  const [text, setText] = useState(initial ?? "");
  const [decision, setDecision] = useState<PermissionRuleDecision>(initialDecision);
  const { busy, error, run } = useMutationState();

  const save = async () => {
    const words = text.trim();
    if (words === "" || busy) return;
    await run(
      async () => {
        const next = await saveWordsRule({
          list,
          text: words,
          decision,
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
      header={{ title: "Auto guidance" }}
      ariaLabel="Auto guidance"
      footer={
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
            Save guidance
          </Button>
        </>
      }
    >
      <form
        id="words-rule"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void save();
        }}
      >
        <Stack gap="sm">
          <Tabs
            variant="segmented"
            label="Guidance preference"
            value={decision}
            onChange={setDecision}
            options={DECISION_OPTIONS}
          />
          <Input
            autoFocus
            aria-label="Auto guidance"
            placeholder="Ask before sending email"
            maxLength={2000}
            disabled={busy}
            value={text}
            error={error ?? undefined}
            onChange={(event) => setText(event.target.value)}
          />
          <Text size="detail" tone="muted">
            Guides Auto mode only. It doesn’t override hard Allow, Ask, or Deny rules.
          </Text>
        </Stack>
      </form>
    </Dialog>
  );
}
