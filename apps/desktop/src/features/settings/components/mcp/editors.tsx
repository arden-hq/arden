import clsx from "clsx";
import { AddBtn, RemoveBtn } from "@/features/settings/components/mcp/atoms";
import {
  type McpSecretDraft,
  MCP_SECRET_DRAFT_KIND
} from "@/features/settings/components/mcp/payload";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";

export function ListEditor({
  values,
  onChange,
  placeholder,
  addLabel,
  mono
}: {
  values: string[];
  onChange: (v: string[]) => void;
  placeholder: string;
  addLabel: string;
  mono?: boolean;
}): React.JSX.Element {
  const update = (i: number, v: string) => {
    const next = values.slice();
    next[i] = v;
    onChange(next);
  };
  const remove = (i: number) => {
    const next = values.filter((_, idx) => idx !== i);
    onChange(next.length === 0 ? [""] : next);
  };
  return (
    <div className="grid gap-1.5">
      {values.map((v, i) => (
        <div key={i} className="flex items-center gap-1.5">
          <Input
            size="sm"
            type="text"
            value={v}
            onChange={(e) => update(i, e.target.value)}
            placeholder={placeholder}
            aria-label={`${placeholder} ${i + 1}`}
            spellCheck={false}
            className={clsx("flex-1", mono && "font-mono")}
          />
          <RemoveBtn onClick={() => remove(i)} />
        </div>
      ))}
      <AddBtn label={addLabel} onClick={() => onChange([...values, ""])} />
    </div>
  );
}

export function SecretEditor({
  drafts,
  onChange,
  addLabel,
  valuePlaceholder
}: {
  drafts: McpSecretDraft[];
  onChange: (drafts: McpSecretDraft[]) => void;
  addLabel: string;
  valuePlaceholder: string;
}): React.JSX.Element {
  const update = (index: number, draft: McpSecretDraft) => {
    const next = drafts.slice();
    next[index] = draft;
    onChange(next);
  };
  const remove = (index: number) => {
    const next = drafts.filter((_, current) => current !== index);
    onChange(next.length === 0 ? [{ kind: "set", name: "", value: "" }] : next);
  };

  return (
    <div className="grid gap-1.5">
      {drafts.map((draft, index) =>
        draft.kind === MCP_SECRET_DRAFT_KIND.retain ? (
          <div
            key={`${draft.name}:${index}`}
            className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-1.5"
          >
            <Input
              size="sm"
              value={draft.name}
              aria-label={`Retained secret ${index + 1}`}
              disabled
              spellCheck={false}
              className="font-mono"
            />
            <Button
              size="sm"
              variant="quiet"
              onClick={() => update(index, { kind: "set", name: draft.name, value: "" })}
            >
              Replace
            </Button>
            <RemoveBtn onClick={() => remove(index)} />
          </div>
        ) : (
          <div key={index} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-1.5">
            <Input
              size="sm"
              value={draft.name}
              onChange={(event) => update(index, { ...draft, name: event.target.value })}
              placeholder="Name"
              aria-label={`Secret name ${index + 1}`}
              spellCheck={false}
              className="font-mono"
            />
            <Input
              size="sm"
              type="password"
              value={draft.value}
              onChange={(event) => update(index, { ...draft, value: event.target.value })}
              placeholder={valuePlaceholder}
              aria-label={`${valuePlaceholder} ${index + 1}`}
              spellCheck={false}
              className="font-mono"
            />
            <RemoveBtn onClick={() => remove(index)} />
          </div>
        )
      )}
      <AddBtn
        label={addLabel}
        onClick={() => onChange([...drafts, { kind: "set", name: "", value: "" }])}
      />
    </div>
  );
}
