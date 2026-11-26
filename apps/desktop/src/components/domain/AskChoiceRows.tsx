import { QUESTION_TEXT } from "@arden-hq/protocol/runs";
import "@/components/ui/work-rows.css";
import { KEY } from "@/lib/dom/keys";
import { OTHER_ROW_KIND, digitKey, type OtherRow } from "@/components/domain/askChoiceModel";
import type { RunQuestion as Question } from "@arden-hq/protocol/runs";
import { ContextMenuItem, MenuFieldRow } from "@/components/ui/MenuItem";
import { Check } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";

export function ChoiceRows({
  question,
  choices,
  disabled,
  picked,
  onPick,
  other,
  numbered
}: {
  question: Question;
  choices: Question["content"]["choices"];
  disabled: boolean;
  picked?: ReadonlySet<string> | undefined;
  onPick: (choiceId: string) => void;
  other: OtherRow;
  numbered: boolean;
}): React.JSX.Element {
  const role = picked === undefined ? "radio" : "checkbox";
  const mark = (checked: boolean) =>
    picked === undefined ? undefined : (
      <span
        className="arden-select-mark ask-block__mark"
        aria-hidden
        data-checked={checked ? "true" : undefined}
      >
        <Check size={ICON.XS} />
      </span>
    );
  return (
    <div
      className="ask-block__choices"
      role={picked === undefined ? "radiogroup" : "group"}
      aria-label={question.content.prompt}
      onKeyDown={(event) => {
        if (event.key !== KEY.arrowDown && event.key !== KEY.arrowUp) return;
        const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(`[role=${role}]`)];
        const at = rows.findIndex((row) => row === event.target);
        if (at < 0) return;
        event.preventDefault();
        const step = event.key === KEY.arrowDown ? 1 : -1;
        rows[(at + step + rows.length) % rows.length]?.focus();
      }}
    >
      {choices.map((choice, index) => (
        <ContextMenuItem
          key={choice.id}
          role={role}
          aria-checked={picked?.has(choice.id) ?? false}
          tabIndex={index === 0 ? 0 : -1}
          rich
          className="ask-block__choice"
          disabled={disabled}
          leading={mark(picked?.has(choice.id) ?? false)}
          shortcut={numbered ? digitKey(index + 1) : undefined}
          aria-keyshortcuts={numbered && index < 9 ? String(index + 1) : undefined}
          onClick={() => onPick(choice.id)}
        >
          <span className="ask-block__choice-text">
            <span className="ask-block__choice-label">{choice.label}</span>
            {choice.detail.kind === QUESTION_TEXT.given && (
              <span className="ask-block__choice-detail">{choice.detail.text}</span>
            )}
          </span>
        </ContextMenuItem>
      ))}
      {other !== null &&
        (other.kind === OTHER_ROW_KIND.field ? (
          <MenuFieldRow
            className="ask-block__choice ask-block__other"
            leading={picked !== undefined ? mark(other.filled) : undefined}
            shortcut={numbered ? digitKey(choices.length + 1) : undefined}
          >
            {other.field}
          </MenuFieldRow>
        ) : (
          <ContextMenuItem
            role={role}
            aria-checked={other.open}
            tabIndex={-1}
            rich
            className="ask-block__choice"
            disabled={disabled}
            leading={mark(other.open)}
            shortcut={numbered ? digitKey(choices.length + 1) : undefined}
            aria-keyshortcuts={
              numbered && choices.length < 9 ? String(choices.length + 1) : undefined
            }
            onClick={other.onOpen}
          >
            <span className="ask-block__choice-text">
              <span className="ask-block__choice-label ask-block__choice-label--other">
                Something else…
              </span>
            </span>
          </ContextMenuItem>
        ))}
    </div>
  );
}
