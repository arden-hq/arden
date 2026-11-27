import { QUESTION_TEXT } from "@arden-hq/protocol/runs";
import "@/components/ui/work-rows.css";
import { digitKey, type OtherRow } from "@/components/domain/askChoiceModel";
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
        className="mt-[calc((1lh-var(--select-mark-size))/2)] inline-grid place-items-center size-[var(--select-mark-size)] flex-none rounded-full text-transparent shadow-[inset_0_0_0_var(--select-mark-ring)_var(--control-edge)] transition-[background,box-shadow,color,transform] duration-[var(--motion-snap)] ease-[var(--smooth-out)] hover:shadow-[inset_0_0_0_var(--select-mark-ring)_var(--ink-soft)] group-hover/choice:group-enabled/choice:not-data-[checked]:shadow-[inset_0_0_0_var(--select-mark-ring)_var(--ink-soft)] active:scale-[var(--press-scale)] data-[checked=true]:text-paper data-[checked=true]:bg-ink data-[checked=true]:shadow-[inset_0_0_0_var(--select-mark-ring)_var(--ink)]"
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
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(`[role=${role}]`)];
        const at = rows.findIndex((row) => row === event.target);
        if (at < 0) return;
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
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
          className="ask-block__choice group/choice"
          disabled={disabled}
          leading={mark(picked?.has(choice.id) ?? false)}
          shortcut={numbered ? digitKey(index + 1) : undefined}
          aria-keyshortcuts={numbered && index < 9 ? String(index + 1) : undefined}
          onClick={() => onPick(choice.id)}
        >
          <span className="grid flex-1 min-w-0 gap-0.5">
            <span className="text-[length:var(--text-body)] leading-[var(--leading-reading)]">
              {choice.label}
            </span>
            {choice.detail.kind === QUESTION_TEXT.given && (
              <span className="text-muted text-[length:var(--text-body)] leading-[var(--leading-reading)] [text-wrap:pretty]">
                {choice.detail.text}
              </span>
            )}
          </span>
        </ContextMenuItem>
      ))}
      {other !== null &&
        (other.kind === "field" ? (
          <MenuFieldRow
            className="ask-block__choice group/choice"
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
            className="ask-block__choice group/choice"
            disabled={disabled}
            leading={mark(other.open)}
            shortcut={numbered ? digitKey(choices.length + 1) : undefined}
            aria-keyshortcuts={
              numbered && choices.length < 9 ? String(choices.length + 1) : undefined
            }
            onClick={other.onOpen}
          >
            <span className="grid flex-1 min-w-0 gap-0.5">
              <span className="text-muted text-[length:var(--text-body)] leading-[var(--leading-reading)]">
                Something else…
              </span>
            </span>
          </ContextMenuItem>
        ))}
    </div>
  );
}
