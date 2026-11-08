import type { SkillRecipe } from "@arden-hq/protocol/skills";
import { useMutationState } from "@/hooks/useMutationState";
import { attempt } from "@arden-hq/std/attempt";
import { Toolbar } from "@/components/ui/Toolbar";
import { useViewStore } from "@/stores/view";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactElement } from "react";

import { editRecipe, saveRecipe } from "@/actions/skills";
import { draftRecipe } from "@/api/skills";
import { Markdown } from "@/components/ui/Markdown";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { PageModal } from "@/components/ui/PageModal";
import { RecipeMessage } from "@/components/layout/RecipeMessage";
import { RichTextField } from "@/components/ui/RichTextField";
import { Select } from "@/components/ui/Select";
import { createTabs } from "@/components/ui/Tabs";
import {
  insertBlank,
  renameBlanks,
  renderDraft,
  serializeEditor
} from "@/features/chat/lib/mentionEditor";
import { placeCaretAtEnd } from "@/lib/dom/caret";
import { blankName, recipeBlanks } from "@/lib/recipes/blanks";
import { showNotice } from "@/lib/toast/toast";
import { useStore } from "@/stores/index";
import type { RecipeEditorState } from "@/stores/types";
import { quoted } from "@arden-hq/std/count";
import { SpaceName } from "@/components/domain/space-mark/SpaceName";
import { EdgeScroll } from "@/components/ui/EdgeScroll";

type Pane = "write" | "preview";
const { Tabs, Tab } = createTabs<Pane>();

const EVERYWHERE = "everywhere";

type Hint =
  | { readonly kind: "idle" }
  | { readonly kind: "finding" }
  | { readonly kind: "found" }
  | { readonly kind: "nothing" }
  | { readonly kind: "failed" };

const HINT_TEXT: Record<Hint["kind"], string> = {
  idle: "Select the words that change each use",
  finding: "Finding what changes…",
  found: "Marked what changes. Click one to rename it",
  nothing: "Nothing here changes from one use to the next",
  failed: "Couldn’t reach the Helper. Mark the words yourself"
};

export function RecipeEditorHost(): ReactElement {
  const start = useViewStore((state) => state.recipeEditor);
  const open = useViewStore((state) => state.openRecipeEditor);
  const close = () => open(null);
  return (
    <PageModal
      open={start !== null}
      onClose={close}
      header={{ title: start?.heading ?? "Recipe" }}
      size="lg"
      elevated
      ariaLabel={start?.heading ?? "Recipe"}
    >
      {start && (
        <RecipeForm
          key={start.name ?? start.heading}
          start={start}
          onClose={close}
          onSave={(recipe, name) =>
            name === undefined ? saveNew(recipe) : editRecipe(name, recipe)
          }
        />
      )}
    </PageModal>
  );
}

async function saveNew(recipe: SkillRecipe): Promise<boolean> {
  const saved = await saveRecipe(recipe);
  if (saved)
    showNotice({
      title: `Saved ${quoted(recipe.title)}`,
      detail:
        recipe.space_id === null
          ? "New chats offer it, and it is in /."
          : "New chats in its Space offer it first, and it is in /."
    });
  return saved;
}

function RecipeForm({
  start,
  onClose,
  onSave
}: {
  start: RecipeEditorState;
  onClose: () => void;
  onSave: (recipe: SkillRecipe, name: string | undefined) => Promise<boolean>;
}): ReactElement {
  const spaces = useStore((state) => state.spaces);
  const [title, setTitle] = useState(start.recipe.title);
  const [prompt, setPrompt] = useState(start.recipe.prompt);
  const [spaceId, setSpaceId] = useState<string | null>(start.recipe.space_id);
  const [pane, setPane] = useState<Pane>("write");
  const [hint, setHint] = useState<Hint>({ kind: "idle" });
  const [canMark, setCanMark] = useState(false);
  const { busy, run } = useMutationState();
  const field = useRef<HTMLDivElement>(null);
  const labelId = useId();

  useEffect(() => {
    const el = field.current;
    if (!el || !start.recipe.title) return;
    el.focus();
    placeCaretAtEnd(el);
  }, [start.recipe.title]);

  useLayoutEffect(() => {
    const el = field.current;
    if (!el || serializeEditor(el) === prompt) return;
    renderDraft(el, prompt, [], [], "recipe");
  }, [prompt, pane]);

  const options = [
    { value: EVERYWHERE, label: "Everywhere" },
    ...spaces.recordOrder.flatMap((id) => {
      const space = spaces.recordsById[id];
      return space ? [{ value: space.space_id, label: space.name }] : [];
    })
  ];
  const spaceName = spaceId === null ? null : (spaces.recordsById[spaceId]?.name ?? null);
  const trimmedTitle = title.trim();
  const trimmedPrompt = prompt.trim();

  function markSelection() {
    const el = field.current;
    const sel = window.getSelection();
    if (!el || !sel || sel.rangeCount === 0) return;
    const words = sel.toString();
    insertBlank(el, blankName(words) ?? "what goes here");
    setPrompt(serializeEditor(el));
    setCanMark(false);
  }

  async function findWhatChanges() {
    if (!trimmedPrompt) return;
    setHint({ kind: "finding" });
    const draft = await attempt(() => draftRecipe(trimmedPrompt)).catch(() => null);
    if (draft === null) {
      setHint({ kind: "failed" });
      return;
    }
    const found = recipeBlanks(draft.prompt).length > 0;
    if (found) setPrompt(draft.prompt);
    if (!trimmedTitle) setTitle(draft.title);
    setHint({ kind: found ? "found" : "nothing" });
  }

  return (
    <form
      className="recipe-editor"
      onSubmit={(event) => {
        event.preventDefault();
        if (!trimmedTitle || !trimmedPrompt || busy) return;
        void run(async () => {
          const saved = await onSave(
            { title: trimmedTitle, prompt: trimmedPrompt, space_id: spaceId },
            start.name
          );
          if (saved) onClose();
        });
      }}
    >
      <Input
        label="Name"
        value={title}
        maxLength={80}
        autoFocus={!start.recipe.title}
        placeholder="Check a posting"
        onChange={(event) => setTitle(event.target.value)}
      />
      <RecipeMessage>
        <div className="recipe-editor__label-row">
          <span id={labelId} className="recipe-editor__label">
            Message
          </span>
          <Tabs variant="pill" value={pane} onChange={setPane}>
            <Tab value="write">Write</Tab>
            <Tab value="preview">Preview</Tab>
          </Tabs>
        </div>
        {pane === "write" ? (
          <RichTextField
            ref={field}
            appearance="field"
            className="recipe-editor__field"
            aria-labelledby={labelId}
            spellCheck={false}
            onInput={(event) => {
              renameBlanks(event.currentTarget);
              setPrompt(serializeEditor(event.currentTarget));
            }}
            onSelect={() => {
              const sel = window.getSelection();
              const words = sel && !sel.isCollapsed ? sel.toString() : "";
              setCanMark(words.trim().length > 0 && !words.includes("\n"));
            }}
          />
        ) : (
          <RecipePreview prompt={prompt} />
        )}
        {pane === "write" && (
          <Toolbar label="Recipe tools" gap="xs" arrows className="recipe-editor__tools">
            <Button
              variant="quiet"
              size="sm"
              disabled={!canMark}
              title="Select the words that change first"
              onMouseDown={(event) => event.preventDefault()}
              onClick={markSelection}
            >
              Fill in each time
            </Button>
            <Button
              variant="quiet"
              size="sm"
              disabled={!trimmedPrompt || hint.kind === "finding"}
              onClick={() => void findWhatChanges()}
            >
              Find what changes
            </Button>
            <span className="recipe-editor__hint" aria-live="polite">
              {HINT_TEXT[hint.kind]}
            </span>
          </Toolbar>
        )}
      </RecipeMessage>
      <div className="recipe-editor__where">
        <span className="recipe-editor__label">Shows in</span>
        <div className="recipe-editor__where-row">
          <Select
            aria-label="Shows in"
            value={spaceId ?? EVERYWHERE}
            options={options}
            onChange={(value) => setSpaceId(value === EVERYWHERE ? null : value)}
            className="recipe-editor__select"
          />
          <span className="recipe-editor__hint">
            {spaceName === null || spaceId === null ? (
              "Offered in every new chat and in /"
            ) : (
              <>
                New chats in <SpaceName spaceKey={spaceId}>{spaceName}</SpaceName> offer it first
              </>
            )}
          </span>
        </div>
      </div>
      <div className="recipe-editor__foot">
        <Button variant="quiet" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={busy || !trimmedTitle || !trimmedPrompt}>
          Save recipe
        </Button>
      </div>
    </form>
  );
}

function RecipePreview({ prompt }: { prompt: string }): ReactElement {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const mark = () => markBlanks(el);
    mark();
    const observer = new MutationObserver(mark);
    observer.observe(el, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [prompt]);
  return (
    <div className="recipe-editor__preview scroll-frame">
      <EdgeScroll ref={host} className="recipe-editor__preview-body scroll-frame__body">
        {prompt.trim() ? (
          <Markdown key={prompt} content={prompt} className="typeset-compact" />
        ) : (
          <p className="recipe-editor__hint">Nothing to preview</p>
        )}
      </EdgeScroll>
    </div>
  );
}

function markBlanks(root: HTMLElement): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.parentElement?.closest("code, pre, .composer-blank")
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT
  });
  const texts: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) texts.push(node as Text);
  for (const text of texts) {
    const value = text.nodeValue ?? "";
    const blanks = recipeBlanks(value);
    if (blanks.length === 0) continue;
    const fragment = document.createDocumentFragment();
    let cursor = 0;
    for (const blank of blanks) {
      fragment.append(value.slice(cursor, blank.start));
      const span = document.createElement("span");
      span.className = "composer-blank";
      span.textContent = value.slice(blank.start + 1, blank.end - 1);
      fragment.append(span);
      cursor = blank.end;
    }
    fragment.append(value.slice(cursor));
    text.replaceWith(fragment);
  }
}
