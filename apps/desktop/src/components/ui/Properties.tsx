import { Input } from "@/components/ui/Input";
import { useMutationState } from "@/hooks/useMutationState";
import { SOURCE_INPUT, SOURCE_LINK } from "@arden-hq/protocol/source-titles";
import { ProseLink, SourceReferences } from "@/components/ui/Markdown";
import {
  isWikiProducerField,
  wikiProducerFieldsUnchanged,
  WIKI_REPORT_FIELDS
} from "@arden-hq/protocol/wiki";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import {
  Fragment,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  type RefObject
} from "react";
import { PopPresence } from "@/components/ui/PopPresence";
import { Reveal } from "@/components/ui/Reveal";
import clsx from "clsx";
import { Result, Schema } from "effect";
import { publicWebUrl } from "@arden-hq/std/url";
import {
  withValueAt,
  parseNewPropertyValue,
  frontmatterValueText,
  type Frontmatter,
  type FrontmatterValue
} from "@/lib/markdown/frontmatter";
import { formatMessageTime } from "@/lib/format/format";
import { usePresenceInert } from "@/lib/motion/presence";
import { Plus, X } from "@/components/icons";
import { Fact, FactAction, FactField, FactList, FactValue } from "@/components/ui/FactList";
import { Section } from "@/components/layout/Layout";
import { ICON } from "@/lib/theme/icons";
import { InlineError } from "@/components/ui/InlineError";

const PRODUCER_LABELS: Readonly<Record<string, string>> = {
  [WIKI_REPORT_FIELDS.automationId]: "Automation",
  [WIKI_REPORT_FIELDS.runId]: "Run",
  [WIKI_REPORT_FIELDS.period]: "Observation period",
  [WIKI_REPORT_FIELDS.sources]: "Sources",
  [WIKI_REPORT_FIELDS.legacyNote]: "Provenance note"
};

type PropKind = "tags" | "list" | "map" | "checkbox" | "number" | "date" | "text";
type FrontmatterMap = { [key: string]: FrontmatterValue };
const TAG_KEYS = new Set(["tags", "aliases"]);
const PROP_EDIT_ERROR_ID = "doc-prop-edit-error";
const MAX_DEPTH = 3;
const parsePropertyJson = Schema.decodeUnknownResult(Schema.fromJsonString(Schema.MutableJson));

function handleEditKey(
  event: KeyboardEvent<HTMLInputElement>,
  onCancel: () => void,
  onEnter: (value: string) => void
) {
  if (event.key === "Escape") {
    event.stopPropagation();
    onCancel();
  } else if (event.key === "Enter") {
    onEnter(event.currentTarget.value);
  }
}

function isMap(value: FrontmatterValue | undefined): value is FrontmatterMap {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function listOf(value: FrontmatterValue | undefined): FrontmatterValue[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function propType(key: string, value: FrontmatterValue): PropKind {
  if (TAG_KEYS.has(key)) return "tags";
  if (Array.isArray(value)) return "list";
  if (isMap(value)) return "map";
  if (typeof value === "boolean") return "checkbox";
  if (typeof value === "number") return "number";
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)) return "date";
  return "text";
}

type EditState =
  | { key: string; mode: "edit" | "append" }
  | { key: string; mode: "items"; source: FrontmatterValue };

export function Properties({
  frontmatter,
  editable,
  hidden,
  defaultOpen = false,
  onChange
}: {
  frontmatter: Frontmatter;
  editable: boolean;
  hidden?: ReadonlySet<string> | undefined;
  defaultOpen?: boolean;
  onChange?: ((next: Frontmatter) => void) | undefined;
}): React.JSX.Element | null {
  const [editState, setEdit] = useState<EditState | null>(null);
  const { error: editError, fail: setEditError } = useMutationState();
  const [adding, setAdding] = useState(false);
  const addKeyRef = useRef<HTMLInputElement>(null);
  const addValueRef = useRef<HTMLInputElement>(null);

  const [itemsDraft, setItemsDraft] = useState<FrontmatterValue[]>([]);
  const itemsRef = useRef<FrontmatterValue[]>([]);
  const itemsInputRef = useRef<HTMLInputElement>(null);
  const invalidItems =
    editState?.mode === "items" &&
    (!editable ||
      hidden?.has(editState.key) ||
      isWikiProducerField({ metadata: frontmatter, key: editState.key }) ||
      JSON.stringify(frontmatter[editState.key]) !== JSON.stringify(editState.source));
  if (invalidItems) setEdit(null);
  const edit = invalidItems ? null : editState;
  const entries = Object.entries(frontmatter).filter(([key]) => !hidden?.has(key));
  if (entries.length === 0 && !editable) return null;

  const commit = (change: (current: Frontmatter) => Frontmatter, keepEditing = false) => {
    if (!editable) return;
    const before = frontmatter;
    const next = change(before);
    if (!wikiProducerFieldsUnchanged({ before, after: next })) {
      setEditError("This property is read-only.");
      return;
    }
    if (!keepEditing) setEdit(null);
    setEditError(null);
    setAdding(false);
    onChange?.(next);
  };
  const setValue = (key: string, value: FrontmatterValue) =>
    commit((current) => ({ ...current, [key]: value }));
  const removeKey = (key: string) => {
    commit((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
  };
  const removeItem = (key: string, index: number) => {
    const current = frontmatter[key];
    if (!Array.isArray(current)) {
      removeKey(key);
      return;
    }
    const items = current.filter((_, i) => i !== index);
    if (items.length === 0) removeKey(key);
    else setValue(key, items);
  };

  const openItems = (key: string, value: FrontmatterValue) => {
    const items = listOf(value);
    itemsRef.current = items;
    setItemsDraft(items);
    setAdding(false);
    setEditError(null);
    setEdit({ key, mode: "items", source: value });
  };
  const changeItems = (key: string, items: FrontmatterValue[]) => {
    itemsRef.current = items;
    setItemsDraft(items);
    commit((current) => {
      const next = { ...current };
      if (items.length === 0) delete next[key];
      else next[key] = items;
      return next;
    }, true);
    itemsInputRef.current?.focus();
  };

  const valueEditor = (
    label: string,
    value: FrontmatterValue,
    save: (next: FrontmatterValue) => void,
    remove: () => void
  ) => (
    <>
      <FactField>
        <Input
          size="sm"
          appearance="contained"
          aria-label={`${label}${typeof value === "object" ? " (JSON)" : ""}`}
          aria-invalid={editError !== null}
          aria-describedby={editError ? PROP_EDIT_ERROR_ID : undefined}
          onChange={() => setEditError(null)}
          defaultValue={
            typeof value === "object" && value != null ? JSON.stringify(value) : String(value)
          }
          autoFocus
          spellCheck={false}
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) =>
            handleEditKey(
              e,
              () => setEdit(null),
              (raw) => {
                if (typeof value === "string") {
                  save(raw);
                  return;
                }
                if (raw.trim() === "") {
                  remove();
                  return;
                }
                const parsed = parsePropertyJson(raw);
                if (
                  Result.isFailure(parsed) ||
                  (typeof value === "number" && typeof parsed.success !== "number")
                ) {
                  setEditError(
                    typeof value === "number" ? "Enter a valid number." : "Enter valid JSON."
                  );
                  return;
                }
                save(parsed.success);
              }
            )
          }
          onBlur={() => setEdit(null)}
        />
      </FactField>
      {typeof value === "object" && <span>JSON value</span>}
      {editError && <InlineError id={PROP_EDIT_ERROR_ID}>{editError}</InlineError>}
    </>
  );

  const editButton = (id: string, body: ReactNode) => (
    <FactValue
      label={`Edit ${id}`}
      onEdit={() => {
        setEditError(null);
        setAdding(false);
        setEdit({ key: id, mode: "edit" });
      }}
    >
      {body}
    </FactValue>
  );

  const renderNested = (
    path: readonly string[],
    value: FrontmatterValue,
    canEdit = editable
  ): ReactNode => {
    if (!canEdit) return <PropertyValue value={value} />;
    const id = path.join("\u0000");
    if (edit?.key === id && edit.mode === "edit")
      return valueEditor(
        path.join("."),
        value,
        (next) => commit((current) => withValueAt(current, path, next)),
        () => commit((current) => withValueAt(current, path, undefined))
      );
    return editButton(id, frontmatterValueText(value));
  };

  const renderValue = (key: string, value: FrontmatterValue, kind: PropKind, canEdit: boolean) => {
    if (canEdit && edit?.key === key && edit.mode === "edit")
      return valueEditor(
        key,
        value,
        (next) => setValue(key, next),
        () => removeKey(key)
      );
    if (
      isWikiProducerField({ metadata: frontmatter, key }) &&
      (key === WIKI_REPORT_FIELDS.automationId || key === WIKI_REPORT_FIELDS.runId)
    )
      return (
        <SourceReferences
          references={[
            {
              type: SOURCE_INPUT.place,
              provider: "arden",
              kind: key === WIKI_REPORT_FIELDS.automationId ? "automation" : "run",
              ref: frontmatterValueText(value),
              title: "",
              link: { kind: SOURCE_LINK.unlinked }
            }
          ]}
        />
      );
    if (
      kind === "list" &&
      isWikiProducerField({ metadata: frontmatter, key }) &&
      key === WIKI_REPORT_FIELDS.sources
    )
      return <SourceReferences references={listOf(value).map(frontmatterValueText)} />;
    if (kind === "tags") {
      const editing = canEdit && edit?.key === key && edit.mode === "items";
      const items = editing ? itemsDraft : listOf(value);
      return (
        <FactValue
          kind="chips"
          label={`Edit ${key}`}
          onEdit={canEdit && !editing ? () => openItems(key, value) : undefined}
        >
          {items.map((item, i) => (
            <Badge
              key={i}
              size="lg"
              wrap
              onRemove={
                editing
                  ? () =>
                      changeItems(
                        key,
                        itemsRef.current.filter((_, index) => index !== i)
                      )
                  : undefined
              }
              removeLabel={`Remove ${frontmatterValueText(item)}`}
            >
              {frontmatterValueText(item)}
            </Badge>
          ))}
          {editing && (
            <FactField>
              <Input
                ref={itemsInputRef}
                appearance="contained"
                size="sm"
                aria-label={`Add to ${key}`}
                aria-invalid={editError !== null}
                aria-describedby={editError ? PROP_EDIT_ERROR_ID : undefined}
                placeholder="add…"
                autoFocus
                spellCheck={false}
                onKeyDown={(e) => {
                  if (e.key === "Backspace" && e.currentTarget.value === "") {
                    e.preventDefault();
                    changeItems(key, itemsRef.current.slice(0, -1));
                    return;
                  }
                  handleEditKey(
                    e,
                    () => setEdit(null),
                    (raw) => {
                      e.preventDefault();
                      const item = raw.trim();
                      if (item === "") return;
                      e.currentTarget.value = "";
                      changeItems(key, [...itemsRef.current, item]);
                    }
                  );
                }}
              />
            </FactField>
          )}
          {editing && editError && <InlineError id={PROP_EDIT_ERROR_ID}>{editError}</InlineError>}
        </FactValue>
      );
    }
    if (kind === "list") {
      const editing = canEdit && edit?.key === key && edit.mode === "append";
      return (
        <FactValue kind="list">
          <PropertyValueList
            values={listOf(value)}
            onRemove={canEdit ? (index) => removeItem(key, index) : undefined}
          />
          {canEdit &&
            (editing ? (
              <FactField>
                <Input
                  appearance="contained"
                  size="sm"
                  aria-label={`Add to ${key}`}
                  placeholder="add…"
                  autoFocus
                  spellCheck={false}
                  onKeyDown={(e) =>
                    handleEditKey(
                      e,
                      () => setEdit(null),
                      (raw) => {
                        const item = raw.trim();
                        if (item === "") setEdit(null);
                        else setValue(key, [...listOf(frontmatter[key]), item]);
                      }
                    )
                  }
                  onBlur={() => setEdit(null)}
                />
              </FactField>
            ) : (
              <FactValue label={`Add to ${key}`} onEdit={() => setEdit({ key, mode: "append" })}>
                <Plus size={ICON.XS} aria-hidden /> Add item
              </FactValue>
            ))}
        </FactValue>
      );
    }
    if (kind === "checkbox") {
      const className = clsx(
        "size-3.5 inline-block border rounded-mark",
        value ? "border-ink bg-ink" : "border-line-strong"
      );
      return canEdit ? (
        <button
          type="button"
          className={className}
          data-hit="24"
          aria-label={key}
          aria-pressed={Boolean(value)}
          onClick={() => setValue(key, !value)}
        />
      ) : (
        <span className={className} />
      );
    }
    const body: ReactNode = <PropertyValue value={value} links={!canEdit} />;
    return canEdit ? editButton(key, body) : body;
  };

  const renderRows = (rows: typeof entries) =>
    rows.map(([key, value]) => {
      const kind = propType(key, value);
      const producerOwned = isWikiProducerField({ metadata: frontmatter, key });
      const canEdit = editable && !producerOwned;
      const label = producerOwned ? (PRODUCER_LABELS[key] ?? key) : key;
      if (producerOwned && key === WIKI_REPORT_FIELDS.sources)
        return (
          <FactSpan key={key}>
            <Section
              label="Sources"
              meta={listOf(value).length}
              fold={{ defaultOpen: false }}
              variant="document"
            >
              {renderValue(key, value, kind, canEdit)}
            </Section>
          </FactSpan>
        );
      return (
        <Fragment key={key}>
          <Fact
            label={label}
            editing={canEdit && edit?.key === key}
            kind={kind === "tags" ? "chips" : "text"}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget)) setEdit(null);
            }}
            end={
              canEdit ? (
                <Button
                  iconOnly
                  size="xs"
                  data-reveal
                  aria-label={`Remove ${key}`}
                  onClick={() => removeKey(key)}
                >
                  <X size={ICON.XS} aria-hidden />
                </Button>
              ) : undefined
            }
          >
            {isMap(value) ? null : renderValue(key, value, kind, canEdit)}
          </Fact>
          {isMap(value) && (
            <NestedRows
              map={value}
              path={[key]}
              editingKey={canEdit ? edit?.key : undefined}
              renderValue={(path, item) => renderNested(path, item, canEdit)}
            />
          )}
        </Fragment>
      );
    });

  return (
    <Section label="Properties" meta={entries.length} fold={{ defaultOpen }} variant="document">
      <FactList layout="document">
        {renderRows(entries)}
        {editable && (
          <PopPresence>
            {adding ? (
              <FactSpan key="add-row" kind="columns" reveal>
                <AddPropertyRow
                  keyRef={addKeyRef}
                  valueRef={addValueRef}
                  onCancel={() => setAdding(false)}
                  error={editError}
                  onCommit={(key, raw) => {
                    if (Object.hasOwn(frontmatter, key)) {
                      setEditError("A property with this name already exists.");
                      return;
                    }
                    setValue(key, parseNewPropertyValue(raw));
                  }}
                />
              </FactSpan>
            ) : (
              <FactSpan key="add-button" reveal>
                <AddPropertyButton
                  onOpen={() => {
                    setEdit(null);
                    setEditError(null);
                    setAdding(true);
                  }}
                />
              </FactSpan>
            )}
          </PopPresence>
        )}
      </FactList>
    </Section>
  );
}

function FactSpan({
  kind = "block",
  reveal = false,
  ref,
  children
}: {
  kind?: "block" | "columns";
  reveal?: boolean;
  ref?: Ref<HTMLDivElement> | undefined;
  children: ReactNode;
}) {
  const className = clsx(
    "grid col-span-full min-w-0 [&>.arden-button]:justify-self-start [&>.arden-button]:ms-[calc(-1*var(--hang-start)*var(--hang-ink))]",
    kind === "columns" ? "grid-cols-subgrid" : "grid-cols-[minmax(0,1fr)]"
  );
  return reveal ? (
    <Reveal ref={ref} className={className}>
      {children}
    </Reveal>
  ) : (
    <div ref={ref} className={className}>
      {children}
    </div>
  );
}

function PropertyValue({ value, links = true }: { value: FrontmatterValue; links?: boolean }) {
  const raw = frontmatterValueText(value);
  const web = links && typeof value === "string" ? publicWebUrl(value) : undefined;
  if (web?.kind === "ok") {
    return (
      <span className="min-w-0 max-w-full whitespace-normal [overflow-wrap:anywhere] [&>.md.typeset]:type-[inherit]! [&>.md.typeset]:[line-height:inherit]!">
        <span className="md typeset typeset-compact">
          <ProseLink href={raw} title={raw}>
            {raw}
          </ProseLink>
        </span>
      </span>
    );
  }
  const [start, end] = raw.split(" to ");
  const interval =
    start !== undefined &&
    end !== undefined &&
    /^\d{4}-\d{2}-\d{2}T/.test(start) &&
    /^\d{4}-\d{2}-\d{2}T/.test(end) &&
    Number.isFinite(Date.parse(start)) &&
    Number.isFinite(Date.parse(end));
  return (
    <span className="min-w-0 max-w-full whitespace-normal [overflow-wrap:anywhere]" title={raw}>
      {interval
        ? `${formatMessageTime(Date.parse(start))} – ${formatMessageTime(Date.parse(end))}`
        : raw}
    </span>
  );
}

function PropertyValueList({
  values,
  onRemove
}: {
  values: FrontmatterValue[];
  onRemove?: ((index: number) => void) | undefined;
}) {
  return (
    <EdgeScroll className="max-h-56 overflow-auto scroll-thin [&_.md.typeset]:type-[inherit]! [&_.md.typeset]:[line-height:inherit]! [&_.md.typeset>ol]:my-0! [&_.arden-icon-button]:inline-grid! [&_.arden-icon-button]:align-middle [&_li>button]:ms-1">
      <div className="md typeset typeset-compact">
        <ol>
          {values.map((value, index) => (
            <li key={index}>
              <PropertyValue value={value} />
              {onRemove && (
                <Button
                  iconOnly
                  size="2xs"
                  aria-label={`Remove ${frontmatterValueText(value)}`}
                  onClick={() => onRemove(index)}
                >
                  <X size={ICON.XS} aria-hidden />
                </Button>
              )}
            </li>
          ))}
        </ol>
      </div>
    </EdgeScroll>
  );
}

function NestedRows({
  map,
  path,
  renderValue,
  editingKey
}: {
  map: FrontmatterMap;
  path: readonly string[];
  renderValue: (path: readonly string[], value: FrontmatterValue) => ReactNode;
  editingKey: string | undefined;
}) {
  const depth = path.length;
  return Object.entries(map).map(([key, item]) => (
    <Fragment key={key}>
      <Fact
        label={key}
        depth={Math.min(depth, MAX_DEPTH)}
        kind="chips"
        editing={editingKey === [...path, key].join("\u0000")}
      >
        {isMap(item) ? null : renderValue([...path, key], item)}
      </Fact>
      {isMap(item) && (
        <NestedRows
          map={item}
          path={[...path, key]}
          renderValue={renderValue}
          editingKey={editingKey}
        />
      )}
    </Fragment>
  ));
}

function AddPropertyButton({ onOpen }: { onOpen: () => void }) {
  const presence = usePresenceInert();
  return (
    <FactAction presence={presence} onClick={onOpen}>
      <Plus size={ICON.XS} aria-hidden />
      Add property
    </FactAction>
  );
}

function AddPropertyRow({
  keyRef,
  valueRef,
  onCancel,
  onCommit,
  error
}: {
  keyRef: RefObject<HTMLInputElement | null>;
  valueRef: RefObject<HTMLInputElement | null>;
  onCancel: () => void;
  onCommit: (key: string, raw: string) => void;
  error: string | null;
}) {
  const presence = usePresenceInert();
  return (
    <Fact
      kind="chips"
      {...presence}
      label={
        <FactField>
          <Input
            size="sm"
            ref={keyRef}
            aria-label="Property name"
            aria-invalid={error !== null}
            aria-describedby={error ? PROP_EDIT_ERROR_ID : undefined}
            placeholder="key"
            autoFocus
            spellCheck={false}
          />
        </FactField>
      }
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) onCancel();
      }}
      onKeyDown={(e: KeyboardEvent<HTMLDivElement>) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onCancel();
          return;
        }
        if (e.key !== "Enter") return;
        const key = keyRef.current?.value.trim() ?? "";
        if (key === "") return;
        onCommit(key, valueRef.current?.value ?? "");
      }}
    >
      <FactField>
        <Input
          size="sm"
          ref={valueRef}
          aria-label="Property value"
          placeholder="value"
          spellCheck={false}
        />
      </FactField>
      {error && <InlineError id={PROP_EDIT_ERROR_ID}>{error}</InlineError>}
    </Fact>
  );
}
