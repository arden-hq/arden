import { SourceTextarea } from "@/components/layout/SourceTextarea";
import { ProseEditorLayout } from "@/components/layout/ProseEditorLayout";
import { MetaText } from "@/components/layout/DetailText";
import { useAfterFrames } from "@/lib/react/useFrames";
import { Kbd } from "@/components/ui/Kbd";
import { useRef, useState, type JSX } from "react";
import { EmptyLine } from "@/components/ui/EmptyLine";
import { Button } from "@/components/ui/Button";
import { ClampedText } from "@/components/ui/ClampedText";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Markdown } from "@/components/ui/Markdown";
import { PageModal } from "@/components/ui/PageModal";
import { createTabs } from "@/components/ui/Tabs";
import { Card, Section } from "@/components/layout/Layout";
import { countOf } from "@arden-hq/std/count";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { EDGE_SCROLL_LOOK } from "@/components/ui/EdgeScrollValues";
import { useShortcut } from "@/lib/shell/shortcutLayer";

const EDITOR_TAB = { write: "write", preview: "preview" } as const;
type EditorTab = (typeof EDITOR_TAB)[keyof typeof EDITOR_TAB];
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
        <ClampedText presentation="card" lines={15} words={words}>
          {trimmed ? <Markdown content={prompt} /> : <EmptyLine>No instructions yet.</EmptyLine>}
        </ClampedText>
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

  useAfterFrames(() => {
    const field = textRef.current;
    if (!field) return;
    field.focus();
    field.setSelectionRange(0, 0);
    field.scrollTop = 0;
  }, 1);

  useShortcut(
    "saveAutomationInstructions",
    (event) => {
      event.preventDefault();
      onSave(text);
      return true;
    },
    !confirming
  );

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
        <ProseEditorLayout
          tabs={
            <Tabs variant="pill" value={tab} label="Editor view" onChange={setTab}>
              <Tab value="write">Write</Tab>
              <Tab value="preview">Preview</Tab>
            </Tabs>
          }
          meta={
            <MetaText>
              {countOf(text.length, "character")}
              {edited ? ", edited" : ""}
            </MetaText>
          }
          hint={
            <>
              Markdown, <Kbd keys="⌘↵" /> save, <Kbd keys="esc" /> cancel
            </>
          }
          actions={
            <>
              <Button variant="quiet" onClick={cancel}>
                Cancel
              </Button>
              <Button variant="primary" onClick={() => onSave(text)}>
                Save
              </Button>
            </>
          }
        >
          {tab === EDITOR_TAB.write ? (
            <SourceTextarea
              ref={textRef}
              place="overlay"
              value={text}
              spellCheck={false}
              label="Instructions (Markdown)"
              onChange={(event) => setText(event.target.value)}
            />
          ) : (
            <EdgeScroll look={EDGE_SCROLL_LOOK.instructionsPreview}>
              <Markdown content={text} />
            </EdgeScroll>
          )}
        </ProseEditorLayout>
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
