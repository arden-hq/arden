import { useRef, useState } from "react";
import { ComposerInputRow, ComposerLayout } from "@/components/layout/ComposerLayout";
import { ComposerControls } from "@/components/layout/ComposerControls";
import { PlainTextField } from "@/components/ui/PlainTextField";
import { ArrowUp, Paperclip } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { Collapse } from "@/components/ui/Collapse";
import { HeightGlide } from "@/components/ui/HeightGlide";
import { clipboardMarkdown } from "@/lib/dom/clipboardMarkdown";
import { ICON } from "@/lib/theme/icons";
import { useFocusWhen } from "@/lib/react/useFocusWhen";
import { KEY } from "@/lib/dom/keys";

export function ComposerField({
  layout = "expanding",
  value,
  onChange,
  onSubmit,
  placeholder,
  ariaLabel,
  waiting = false,
  waitingPlaceholder = "Waiting for the current run…",
  busy = false,
  attach,
  submitLabel = "Send",
  autoFocus = false,
  onDismiss
}: {
  layout?: ComposerFieldLayout;
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  placeholder: string;
  ariaLabel: string;
  waiting?: boolean;
  waitingPlaceholder?: string;
  busy?: boolean;
  attach?: {
    onFiles: (files: File[]) => void;
    accept?: string;
    label: string;
    disabled?: boolean;
  };
  submitLabel?: string;
  autoFocus?: boolean;
  onDismiss?: () => void;
}): React.JSX.Element {
  const [focused, setFocused] = useState(autoFocus);
  const fileRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLDivElement>(null);
  useFocusWhen(autoFocus === true, () => inputRef.current?.focus());
  const hasDraft = value.trim().length > 0;
  const expanded = layout === COMPOSER_FIELD_LAYOUT.inline || focused || hasDraft || busy;
  const sendable = hasDraft && !busy && !waiting;

  return (
    <form
      data-size="compact"
      data-layout={layout}
      data-state={expanded ? "card" : "pill"}
      className="board-composer surface-panel surface-radius-md"
      onSubmit={(e) => {
        e.preventDefault();
        if (sendable) onSubmit();
      }}
    >
      <ComposerLayout role={layout === COMPOSER_FIELD_LAYOUT.inline ? "compact-inline" : "compact"}>
        <HeightGlide snap={value.length === 0} pin="start">
          <ComposerInputRow>
            <PlainTextField
              ref={inputRef}
              value={value}
              onValueChange={onChange}
              aria-label={ariaLabel}
              placeholder={waiting ? waitingPlaceholder : placeholder}
              spellCheck={false}
              onFocus={() => setFocused(true)}
              onBlur={() => {
                setFocused(false);
                if (!value.trim()) onDismiss?.();
              }}
              onPaste={(e) => {
                const markdown = clipboardMarkdown(e.clipboardData);
                if (markdown === undefined) return;
                e.preventDefault();
                document.execCommand("insertText", false, markdown);
              }}
              onKeyDown={(e) => {
                if (e.key === KEY.escape) {
                  e.preventDefault();
                  onDismiss?.();
                  return;
                }
                if (e.key === KEY.enter && !e.shiftKey) {
                  e.preventDefault();
                  if (sendable) onSubmit();
                }
              }}
              className="board-composer__input board-composer__plain-input min-w-0 flex-1 text-ink"
            />
          </ComposerInputRow>
        </HeightGlide>
        <Collapse className="board-composer__tools" mode="height" open={expanded}>
          <ComposerControls
            start={
              attach && (
                <>
                  <Button
                    iconOnly
                    shape="circle"
                    className="composer-tool-button composer-toolbar-control"
                    onClick={() => fileRef.current?.click()}
                    disabled={busy || attach.disabled}
                    aria-label={attach.label}
                    title={attach.label}
                  >
                    <Paperclip size={ICON.LG} />
                  </Button>
                  <input
                    ref={fileRef}
                    type="file"
                    accept={attach.accept}
                    multiple
                    hidden
                    onChange={(e) => {
                      if (e.target.files?.length) attach.onFiles(Array.from(e.target.files));
                      e.target.value = "";
                    }}
                  />
                </>
              )
            }
          >
            <button
              type="submit"
              disabled={!sendable}
              aria-label={submitLabel}
              title={submitLabel}
              className="board-composer__send hover:opacity-90 active:scale-[0.97]"
            >
              <ArrowUp size={ICON.LG} />
            </button>
          </ComposerControls>
        </Collapse>
      </ComposerLayout>
    </form>
  );
}

const COMPOSER_FIELD_LAYOUT = { expanding: "expanding", inline: "inline" } as const;
type ComposerFieldLayout = (typeof COMPOSER_FIELD_LAYOUT)[keyof typeof COMPOSER_FIELD_LAYOUT];
