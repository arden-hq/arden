import { Input } from "@/components/ui/Input";
import { useMutationState } from "@/hooks/useMutationState";
import { SOURCE_INPUT, SOURCE_LINK } from "@arden-hq/protocol/source-titles";
import { SourceReferences } from "@/components/ui/Markdown";
import {
  isWikiProducerField,
  wikiProducerFieldsUnchanged,
  WIKI_REPORT_FIELDS
} from "@arden-hq/protocol/wiki";
import { PropertyValue, PropertyValueList } from "@/components/ui/PropertyValue";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Fragment, useRef, useState, type ReactNode } from "react";
import { PopPresence } from "@/components/ui/PopPresence";
import clsx from "clsx";
import { Result } from "effect";
import {
  withValueAt,
  parseNewPropertyValue,
  frontmatterValueText,
  type Frontmatter,
  type FrontmatterValue
} from "@/lib/markdown/frontmatter";
import { Plus, X } from "@/components/icons";
import { Fact, FactField, FactList, FactValue } from "@/components/ui/FactList";
import { Section } from "@/components/layout/Layout";
import { FactSpan } from "@/components/layout/FactSpan";
import { ICON } from "@/lib/theme/icons";
import { InlineError } from "@/components/ui/InlineError";
import {
  PRODUCER_LABELS,
  PROP_EDIT_ERROR_ID,
  type PropKind,
  isMap,
  listOf,
  parsePropertyJson,
  propType,
  PROP_KIND
} from "@/components/ui/propertyModel";
import { AddPropertyButton, AddPropertyRow } from "@/components/ui/PropertyAdd";
import { NestedRows } from "@/components/ui/PropertyNested";
import { KEY } from "@/lib/dom/keys";

const EDIT_STATE_MODE = { edit: "edit", items: "items", append: "append" } as const;

type EditState =
  | { key: string; mode: typeof EDIT_STATE_MODE.edit | typeof EDIT_STATE_MODE.append }
  | { key: string; mode: typeof EDIT_STATE_MODE.items; source: FrontmatterValue };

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
    editState?.mode === EDIT_STATE_MODE.items &&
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
    setEdit({ key, mode: EDIT_STATE_MODE.items, source: value });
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
          onKeyDown={(e) => {
            if (e.key === KEY.escape) {
              e.stopPropagation();
              setEdit(null);
              return;
            }
            if (e.key !== KEY.enter) return;
            const raw = e.currentTarget.value;
            if (typeof value === "string") {
              save(raw);
              return;
            }
            if (raw.trim() === "") {
              remove();
              return;
            }
            const parsed = parsePropertyJson(raw);
            if (Result.isFailure(parsed)) {
              setEditError(
                typeof value === "number" ? "Enter a valid number." : "Enter valid JSON."
              );
              return;
            }
            if (typeof value === "number" && typeof parsed.success !== "number") {
              setEditError("Enter a valid number.");
              return;
            }
            save(parsed.success);
          }}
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
        setEdit({ key: id, mode: EDIT_STATE_MODE.edit });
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
    if (edit?.key === id && edit.mode === EDIT_STATE_MODE.edit)
      return valueEditor(
        path.join("."),
        value,
        (next) => commit((current) => withValueAt(current, path, next)),
        () => commit((current) => withValueAt(current, path, undefined))
      );
    return editButton(id, frontmatterValueText(value));
  };

  const renderValue = (key: string, value: FrontmatterValue, kind: PropKind, canEdit: boolean) => {
    if (canEdit && edit?.key === key && edit.mode === EDIT_STATE_MODE.edit)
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
      kind === PROP_KIND.list &&
      isWikiProducerField({ metadata: frontmatter, key }) &&
      key === WIKI_REPORT_FIELDS.sources
    )
      return <SourceReferences references={listOf(value).map(frontmatterValueText)} />;
    if (kind === PROP_KIND.tags) {
      const editing = canEdit && edit?.key === key && edit.mode === EDIT_STATE_MODE.items;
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
                  if (e.key === KEY.escape) {
                    e.stopPropagation();
                    setEdit(null);
                    return;
                  }
                  if (e.key === KEY.backspace && e.currentTarget.value === "") {
                    e.preventDefault();
                    changeItems(key, itemsRef.current.slice(0, -1));
                    return;
                  }
                  if (e.key !== KEY.enter) return;
                  e.preventDefault();
                  const item = e.currentTarget.value.trim();
                  if (item === "") return;
                  e.currentTarget.value = "";
                  changeItems(key, [...itemsRef.current, item]);
                }}
              />
            </FactField>
          )}
          {editing && editError && <InlineError id={PROP_EDIT_ERROR_ID}>{editError}</InlineError>}
        </FactValue>
      );
    }
    if (kind === PROP_KIND.list) {
      const editing = canEdit && edit?.key === key && edit.mode === EDIT_STATE_MODE.append;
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
                  onKeyDown={(e) => {
                    if (e.key === KEY.escape) {
                      e.stopPropagation();
                      setEdit(null);
                      return;
                    }
                    if (e.key !== KEY.enter) return;
                    const item = e.currentTarget.value.trim();
                    if (item === "") {
                      setEdit(null);
                      return;
                    }
                    setValue(key, [...listOf(frontmatter[key]), item]);
                  }}
                  onBlur={() => setEdit(null)}
                />
              </FactField>
            ) : (
              <FactValue
                label={`Add to ${key}`}
                onEdit={() => setEdit({ key, mode: EDIT_STATE_MODE.append })}
              >
                <Plus size={ICON.XS} aria-hidden /> Add item
              </FactValue>
            ))}
        </FactValue>
      );
    }
    if (kind === PROP_KIND.checkbox) {
      const className = clsx("doc-prop-check", value && "on");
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
            kind={kind === PROP_KIND.tags ? "chips" : "text"}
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
