import { Kbd } from "@/components/ui/Kbd";
import { useEffect, useRef, useState, type JSX } from "react";
import { EmptyLine } from "@/components/ui/EmptyLine";
import { ChevronDown, Pencil } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useClampedText } from "@/components/ui/useClampedText";
import { Markdown } from "@/components/ui/Markdown";
import { PageModal } from "@/components/ui/PageModal";
import { createTabs } from "@/components/ui/Tabs";
import { ICON } from "@/lib/theme/icons";
import { Card, Section } from "@/components/layout/Layout";
import { countOf } from "@arden-hq/std/count";
import { EdgeScroll } from "@/components/ui/EdgeScroll";

type EditorTab = "write" | "preview";
const { Tabs, Tab } = createTabs<EditorTab>();

export function AutomationInstructions({
  prompt,
  automationName,
  editable,
  onSave,
  onReset
}: {
  prompt: string;
  automationName: string;
  editable: boolean;
  onReset?: () => void;
  onSave: (prompt: string) => Promise<boolean>;
}): JSX.Element {
  const [editing, setEditing] = useState<{ draft: string | null } | null>(null);
  const { clip, over, open: expanded, toggle } = useClampedText(15);
  const editRef = useRef<HTMLButtonElement>(null);
  const trimmed = prompt.trim();
  const words = trimmed ? trimmed.split(/\s+/).length : 0;

  return (
    <Section
      label="Instructions"
      fold
      end={
        editable
          ? {
              kind: "value",
              node: (
                <>
                  {onReset && (
                    <Button size="sm" onClick={onReset}>
                      Reset
                    </Button>
                  )}
                  <Button
                    ref={editRef}
                    size="sm"
                    leadingIcon={Pencil}
                    aria-haspopup="dialog"
                    onClick={() => setEditing({ draft: null })}
                  >
                    Edit
                  </Button>
                </>
              )
            }
          : undefined
      }
    >
      <Card>
        <div className="automation-instructions">
          <div {...clip} className="clamped-text automation-instructions__body">
            {trimmed ? <Markdown content={prompt} /> : <EmptyLine>No instructions yet.</EmptyLine>}
          </div>
          {over && (
            <button
              type="button"
              className="automation-instructions__more"
              aria-expanded={expanded}
              onClick={toggle}
            >
              <span>{expanded ? "Show less" : "Show all"}</span>
              <ChevronDown size={ICON.SM} aria-hidden />
              <span className="automation-instructions__count">{countOf(words, "word")}</span>
            </button>
          )}
        </div>
      </Card>
      {editing && (
        <InstructionsEditor
          prompt={prompt}
          initialText={editing.draft ?? prompt}
          automationName={automationName}
          onSave={(next) => {
            setEditing(null);
            editRef.current?.focus();
            if (next === prompt) return;
            void onSave(next).then((saved) => {
              if (!saved) setEditing({ draft: next });
            });
          }}
          onCancel={() => {
            setEditing(null);
            editRef.current?.focus();
          }}
        />
      )}
    </Section>
  );
}

function InstructionsEditor({
  prompt,
  initialText,
  automationName,
  onSave,
  onCancel
}: {
  prompt: string;
  initialText: string;
  automationName: string;
  onSave: (prompt: string) => void;
  onCancel: () => void;
}): JSX.Element {
  const [text, setText] = useState(initialText);
  const [tab, setTab] = useState<EditorTab>("write");
  const [confirming, setConfirming] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const edited = text !== prompt;

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const field = textRef.current;
      if (!field) return;
      field.focus();
      field.setSelectionRange(0, 0);
      field.scrollTop = 0;
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  const cancel = () => {
    if (edited) {
      setConfirming(true);
      return;
    }
    onCancel();
  };

  return (
    <>
      <PageModal
        open
        onClose={cancel}
        header={{
          title: "Edit instructions",
          meta: automationName
        }}
        ariaLabel="Edit instructions"
        size="xl"
        fullHeight
      >
        <div
          className="automation-instructions-editor"
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              onSave(text);
            }
          }}
        >
          <div className="automation-instructions-editor__tabs">
            <Tabs variant="pill" value={tab} label="Editor view" onChange={setTab}>
              <Tab value="write">Write</Tab>
              <Tab value="preview">Preview</Tab>
            </Tabs>
            <span className="automation-instructions-editor__meta">
              {countOf(text.length, "character")}
              {edited ? ", edited" : ""}
            </span>
          </div>
          <div className="automation-instructions-editor__body">
            {tab === "write" ? (
              <textarea
                ref={textRef}
                value={text}
                spellCheck={false}
                aria-label="Instructions (Markdown)"
                className="automation-instructions-editor__text"
                onChange={(event) => setText(event.target.value)}
              />
            ) : (
              <EdgeScroll className="automation-instructions-editor__preview">
                <Markdown content={text} />
              </EdgeScroll>
            )}
          </div>
          <footer className="automation-instructions-editor__foot">
            <span className="automation-instructions-editor__hint">
              Markdown, <Kbd keys="⌘↵" /> save, <Kbd keys="esc" /> cancel
            </span>
            <Button variant="quiet" onClick={cancel}>
              Cancel
            </Button>
            <Button variant="primary" onClick={() => onSave(text)}>
              Save
            </Button>
          </footer>
        </div>
      </PageModal>
      <ConfirmDialog
        open={confirming}
        elevated
        title="Discard your changes?"
        cancelLabel="Keep editing"
        confirmLabel="Discard changes"
        onCancel={() => {
          setConfirming(false);
          textRef.current?.focus();
        }}
        onConfirm={onCancel}
      />
    </>
  );
}
