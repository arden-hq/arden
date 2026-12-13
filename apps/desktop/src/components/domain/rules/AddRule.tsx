import { useMemo, useState, type FormEvent, type MouseEvent, type ReactNode } from "react";
import { useMutationState } from "@/hooks/useMutationState";
import {
  PATH_ACTION,
  RULE_ACTION,
  RULE_DECISION_WORD,
  type NewPermissionRule,
  type PermissionRuleItem,
  type PermissionRuleList
} from "@arden-hq/protocol/permissions";
import type { ToolCatalogEntry } from "@arden-hq/protocol/tools";
import { isApiStatus } from "@/api/core";
import { saveRule } from "@/api/permissions";
import { dialogBridge } from "@/lib/desktop/bridge";
import { listToolsApi } from "@/api/settings";
import { Stack } from "@/components/layout/Layout";
import { Select } from "@/components/ui/Select";
import { RULE_DECISIONS } from "./ruleGroups";
import { InlineError } from "@/components/ui/InlineError";
import { Button } from "@/components/ui/Button";
import { ContextMenu } from "@/components/ui/ContextMenu";
import { menuUnder, type MenuAt } from "@/components/ui/menuAt";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { ListRow } from "@/components/ui/ListRow";
import { SearchInput } from "@/components/ui/SearchInput";
import { toolDisplayName } from "@/domain/activity/toolTitle";
import { useQuery } from "@tanstack/react-query";
import { ruleSentence, ruleText } from "@/domain/approval/ruleSentence";
import { queryClient } from "@/lib/data/queryClient";
import { SEPARATOR, type MenuAction, type MenuEntry } from "@/lib/menu/model";
import { useMcpServers } from "@/stores/server-lists";
import { quoted } from "@arden-hq/std/count";
import { RULE_ICON } from "./PermissionRuleRow";
import { WordsRuleDialog } from "./WordsRuleDialog";

type DraftState = { readonly list: PermissionRuleList } & (
  | { readonly kind: "words" | "command" | "tool" }
  | {
      readonly kind: "decision";
      readonly title: string;
      readonly subject: NewPermissionRule["subject"];
    }
);

const DRAFT_TITLE: Record<DraftState["kind"], string> = {
  words: "Rule in your words",
  command: "Command",
  tool: "Tool",
  decision: "Choose a rule"
};

const FOLDER_RULES = [
  { id: "use", label: `${PATH_ACTION.read}…`, access: "read", decision: "allow" },
  { id: "change", label: `${PATH_ACTION.change}…`, access: "change", decision: "allow" },
  { id: "never", label: `${RULE_DECISION_WORD.never} files in…`, access: "read", decision: "never" }
] as const;

const addError = (cause: unknown): string => {
  if (isApiStatus(cause, 409)) return "This rule already exists.";
  return isApiStatus(cause, 422) ? "Can’t save this rule." : "Couldn’t add it. Try again.";
};

const readTools = async (): Promise<ToolCatalogEntry[]> => [...(await listToolsApi()).tools];

const flat = (entries: readonly MenuEntry[]): MenuAction[] =>
  entries.flatMap((entry) => {
    if ("children" in entry) return [...entry.children];
    return "run" in entry ? [entry] : [];
  });

const sameList = (left: PermissionRuleList, right: PermissionRuleList): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

export interface AddRuleTrigger {
  readonly open: (event: MouseEvent<HTMLElement>) => void;
  readonly expanded: boolean;
  readonly disabled: boolean;
}

export function AddRule({
  list,
  also,
  rules,
  trigger,
  align,
  onSaved
}: {
  list: PermissionRuleList;
  also?: { readonly label: string; readonly list: PermissionRuleList };
  rules: readonly PermissionRuleItem[];
  trigger: (props: AddRuleTrigger) => ReactNode;
  align: "start" | "end";
  onSaved: (rules: PermissionRuleItem[]) => void;
}): React.JSX.Element {
  const servers = useMcpServers();
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const [draft, setDraft] = useState<DraftState>();
  const { busy: saving, error: saveError, run, reset } = useMutationState();
  const error = saveError ?? undefined;

  const save = async (
    target: PermissionRuleList,
    subject: NewPermissionRule["subject"],
    decision: NewPermissionRule["decision"]
  ) => {
    await run(async () => {
      const next = await saveRule({ list: target, decision, subject });
      onSaved(next);
      setDraft(undefined);
    }, addError);
  };

  const held = (target: PermissionRuleList) => rules.filter((rule) => sameList(rule.list, target));
  const open = (kind: "words" | "command" | "tool", target: PermissionRuleList) => {
    reset();
    setDraft({ kind, list: target });
  };
  const entriesFor = (target: PermissionRuleList): MenuEntry[] => {
    const ruled = new Set(
      held(target).flatMap((rule) =>
        rule.subject.kind === "connector" ? [rule.subject.server] : []
      )
    );
    const connectors = (servers ?? []).filter((server) => !ruled.has(server.name));
    const hostAsks = held(target).some((rule) => rule.subject.kind === "host_commands");
    return [
      {
        id: "words",
        label: "In your words…",
        icon: RULE_ICON.words,
        run: () => open("words", target)
      },
      {
        id: "command",
        label: "Command…",
        icon: RULE_ICON.command,
        run: () => open("command", target)
      },
      { id: "tool", label: "Tool…", icon: RULE_ICON.tool, run: () => open("tool", target) },
      {
        id: "folder",
        label: "Folder",
        icon: RULE_ICON.path,
        children: FOLDER_RULES.map((rule) => ({
          id: rule.id,
          label: rule.label,
          run: () =>
            void dialogBridge()
              .pickDirectory()
              .then((path) => {
                if (path)
                  void save(target, { kind: "path", path, access: rule.access }, rule.decision);
              })
        }))
      },
      ...(connectors.length === 0
        ? []
        : [
            {
              id: "connector",
              label: "Connector",
              icon: RULE_ICON.connector,
              children: connectors.map((server) => ({
                id: server.name,
                label: `${RULE_ACTION.use} ${server.name}`,
                run: () =>
                  setDraft({
                    kind: "decision",
                    list: target,
                    title: server.name,
                    subject: { kind: "connector", server: server.name }
                  })
              }))
            }
          ]),
      ...(hostAsks
        ? []
        : [
            SEPARATOR,
            {
              id: "host",
              label: ruleText(ruleSentence({ kind: "host_commands" })),
              icon: RULE_ICON.host_commands,
              run: () => void save(target, { kind: "host_commands" }, "ask")
            }
          ])
    ];
  };
  const entries: MenuEntry[] =
    also === undefined
      ? entriesFor(list)
      : [
          ...entriesFor(list),
          SEPARATOR,
          { id: "also", label: also.label, children: flat(entriesFor(also.list)) }
        ];
  const ruledTools = new Set(
    draft === undefined
      ? []
      : held(draft.list).flatMap((rule) =>
          rule.subject.kind === "tool" ? [rule.subject.tool] : []
        )
  );

  let draftBody: ReactNode = null;
  if (draft?.kind === "tool")
    draftBody = (
      <ToolPick
        ruled={ruledTools}
        error={error}
        onPick={(tool, title) =>
          setDraft({ kind: "decision", list: draft.list, title, subject: { kind: "tool", tool } })
        }
      />
    );
  else if (draft?.kind === "decision")
    draftBody = (
      <ChooseRule
        title={draft.title}
        error={error}
        onSave={(decision) => void save(draft.list, draft.subject, decision)}
      />
    );
  else if (draft?.kind === "command")
    draftBody = (
      <CommandDraft
        error={error}
        onSubmit={(text) =>
          setDraft({
            kind: "decision",
            list: draft.list,
            title: text,
            subject: { kind: "command", command: text }
          })
        }
      />
    );

  return (
    <>
      {trigger({
        expanded: menu !== null,
        disabled: saving,
        open: (event) => setMenu(menuUnder(event, align))
      })}
      <ContextMenu
        state={menu}
        onClose={() => setMenu(null)}
        ariaLabel="Add rule"
        entries={menu === null ? [] : entries}
      />
      {draft?.kind === "words" && (
        <WordsRuleDialog
          open
          list={draft.list}
          onClose={() => setDraft(undefined)}
          onSaved={onSaved}
        />
      )}
      <Dialog
        open={draft !== undefined && draft.kind !== "words"}
        onClose={() => setDraft(undefined)}
        size="sm"
        header={{ title: draft === undefined ? "" : DRAFT_TITLE[draft.kind] }}
        ariaLabel="Add rule"
        {...(draft?.kind === "tool"
          ? {}
          : {
              footer: (
                <>
                  <Button variant="quiet" onClick={() => setDraft(undefined)}>
                    Cancel
                  </Button>
                  <Button variant="primary" type="submit" form="add-rule" disabled={saving}>
                    {draft?.kind === "command" ? "Next" : "Add rule"}
                  </Button>
                </>
              )
            })}
      >
        {draftBody}
      </Dialog>
    </>
  );
}

function CommandDraft({
  error,
  onSubmit
}: {
  error: string | undefined;
  onSubmit: (text: string) => void;
}) {
  const [text, setText] = useState("");
  return (
    <form
      id="add-rule"
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        if (text.trim() !== "") onSubmit(text.trim());
      }}
    >
      <Input
        autoFocus
        aria-label={DRAFT_TITLE.command}
        placeholder="gh pr view"
        className="font-mono"
        value={text}
        error={error}
        onChange={(event) => setText(event.target.value)}
      />
    </form>
  );
}

function ChooseRule({
  title,
  error,
  onSave
}: {
  title: string;
  error: string | undefined;
  onSave: (decision: NewPermissionRule["decision"]) => void;
}) {
  const [decision, setDecision] = useState<NewPermissionRule["decision"]>("ask");
  return (
    <Stack
      as="form"
      gap="sm"
      id="add-rule"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(decision);
      }}
    >
      <Select
        label={title}
        value={decision}
        options={RULE_DECISIONS.map((value) => ({ value, label: RULE_DECISION_WORD[value] }))}
        onChange={setDecision}
      />
      {error !== undefined && <InlineError>{error}</InlineError>}
    </Stack>
  );
}

function ToolPick({
  ruled,
  error,
  onPick
}: {
  ruled: ReadonlySet<string>;
  error: string | undefined;
  onPick: (tool: string, title: string) => void;
}) {
  const read = useQuery({ queryKey: ["tools"], queryFn: readTools }, queryClient);
  const [query, setQuery] = useState("");
  const tools = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (read.data ?? []).filter(
      (tool) =>
        !ruled.has(tool.name) && `${tool.displayName} ${tool.name}`.toLowerCase().includes(needle)
    );
  }, [read.data, query, ruled]);
  return (
    <div className="grid gap-3">
      <SearchInput value={query} onChange={setQuery} placeholder="Search tools" autoFocus />
      {error !== undefined && <InlineError>{error}</InlineError>}
      <div className="row-list">
        {tools.length === 0 && read.data !== undefined && (
          <ListRow label={`No tools match ${quoted(query.trim())}`} />
        )}
        {tools.map((tool) => (
          <ListRow
            key={tool.name}
            as="button"
            label={toolDisplayName(tool.displayName)}
            onClick={() => onPick(tool.name, toolDisplayName(tool.displayName))}
          />
        ))}
      </div>
    </div>
  );
}
