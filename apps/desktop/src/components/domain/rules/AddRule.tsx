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
import { InlineError } from "@/components/ui/InlineError";
import { Button } from "@/components/ui/Button";
import { ContextMenu } from "@/components/ui/ContextMenu";
import { menuUnder, type MenuAt } from "@/components/ui/menuAt";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { ListRow } from "@/components/ui/ListRow";
import { SearchInput } from "@/components/ui/SearchInput";
import { toolDisplayName } from "@/domain/activity/toolTitle";
import { ruleSentence, ruleText } from "@/domain/approval/ruleSentence";
import { useCachedRead } from "@/hooks/useCachedRead";
import { SEPARATOR, type MenuAction, type MenuEntry } from "@/lib/menu/model";
import { useMcpServers } from "@/stores/server-lists";
import { quoted } from "@arden-hq/std/count";
import { RULE_ICON } from "./ruleIcon";
import { WordsRuleDialog } from "./WordsRuleDialog";
import "./rules.css";
import {
  NEW_PERMISSION_RULE_KIND,
  PERMISSION_RULE_SUBJECT_KIND
} from "@/lib/protocolValues/permissions";

const DRAFT = { words: "words", command: "command", tool: "tool" } as const;
type Draft = (typeof DRAFT)[keyof typeof DRAFT];

const DRAFT_TITLE: Record<Draft, string> = {
  words: "Rule in your words",
  command: "Command",
  tool: "Tool"
};

const FOLDER_RULES = [
  { id: "use", label: `${PATH_ACTION.read}…`, access: "read", decision: "allow" },
  { id: "change", label: `${PATH_ACTION.change}…`, access: "change", decision: "allow" },
  { id: "never", label: `${RULE_DECISION_WORD.never} files in…`, access: "read", decision: "never" }
] as const;

const addError = (cause: unknown): string => {
  if (isApiStatus(cause, 409)) return "That rule is already on the list.";
  return isApiStatus(cause, 422) ? "Arden keeps no rule for that." : "Couldn’t add it. Try again.";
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
  const [draft, setDraft] = useState<{ readonly kind: Draft; readonly list: PermissionRuleList }>();
  const { busy: saving, error: saveError, run, reset } = useMutationState();
  const error = saveError ?? undefined;

  const save = async (
    target: PermissionRuleList,
    subject: NewPermissionRule["subject"],
    chosen?: NewPermissionRule["decision"]
  ) => {
    let decision: NewPermissionRule["decision"] = chosen ?? "allow";
    if (subject.kind === NEW_PERMISSION_RULE_KIND.hostCommands) decision = "ask";
    await run(async () => {
      const next = await saveRule({ list: target, decision, subject });
      onSaved(next);
      setDraft(undefined);
    }, addError);
  };

  const held = (target: PermissionRuleList) => rules.filter((rule) => sameList(rule.list, target));
  const open = (kind: Draft, target: PermissionRuleList) => {
    reset();
    setDraft({ kind, list: target });
  };
  const entriesFor = (target: PermissionRuleList): MenuEntry[] => {
    const ruled = new Set(
      held(target).flatMap((rule) =>
        rule.subject.kind === PERMISSION_RULE_SUBJECT_KIND.connector ? [rule.subject.server] : []
      )
    );
    const connectors = (servers ?? []).filter((server) => !ruled.has(server.name));
    const hostAsks = held(target).some(
      (rule) => rule.subject.kind === PERMISSION_RULE_SUBJECT_KIND.hostCommands
    );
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
                run: () => void save(target, { kind: "connector", server: server.name })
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
              run: () => void save(target, { kind: "host_commands" })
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
          rule.subject.kind === PERMISSION_RULE_SUBJECT_KIND.tool ? [rule.subject.tool] : []
        )
  );

  let draftBody: ReactNode = null;
  if (draft?.kind === DRAFT.tool)
    draftBody = (
      <ToolPick
        ruled={ruledTools}
        error={error}
        onPick={(tool) => void save(draft.list, { kind: "tool", tool })}
      />
    );
  else if (draft !== undefined)
    draftBody = (
      <TextDraft
        key={draft.kind}
        draft="command"
        error={error}
        onSubmit={(text) => void save(draft.list, { kind: "command", command: text })}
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
      {draft?.kind === DRAFT.words && (
        <WordsRuleDialog
          open
          list={draft.list}
          onClose={() => setDraft(undefined)}
          onSaved={onSaved}
        />
      )}
      <Dialog
        open={draft !== undefined && draft.kind !== DRAFT.words}
        onClose={() => setDraft(undefined)}
        size="sm"
        header={{ title: draft === undefined ? "" : DRAFT_TITLE[draft.kind] }}
        ariaLabel="Add rule"
        {...(draft?.kind === DRAFT.tool
          ? {}
          : {
              footer: (
                <>
                  <Button variant="quiet" onClick={() => setDraft(undefined)}>
                    Cancel
                  </Button>
                  <Button variant="primary" type="submit" form="add-rule" disabled={saving}>
                    Add rule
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

function TextDraft({
  draft,
  error,
  onSubmit
}: {
  draft: TextDraftDraft;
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
        aria-label={DRAFT_TITLE[draft]}
        placeholder={draft === TEXT_DRAFT.command ? "gh pr view" : "Edit your email"}
        className={draft === TEXT_DRAFT.command ? "font-mono" : undefined}
        value={text}
        error={error}
        onChange={(event) => setText(event.target.value)}
      />
    </form>
  );
}

const TEXT_DRAFT = { command: "command" } as const;
type TextDraftDraft = (typeof TEXT_DRAFT)[keyof typeof TEXT_DRAFT];

function ToolPick({
  ruled,
  error,
  onPick
}: {
  ruled: ReadonlySet<string>;
  error: string | undefined;
  onPick: (tool: string) => void;
}) {
  const read = useCachedRead("tools", readTools);
  const [query, setQuery] = useState("");
  const tools = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (read.value ?? []).filter(
      (tool) =>
        !ruled.has(tool.name) && `${tool.displayName} ${tool.name}`.toLowerCase().includes(needle)
    );
  }, [read.value, query, ruled]);
  return (
    <div className="rule-pick">
      <SearchInput value={query} onChange={setQuery} placeholder="Search tools" autoFocus />
      {error !== undefined && <InlineError>{error}</InlineError>}
      <div className="row-list">
        {tools.length === 0 && read.value !== undefined && (
          <ListRow label={`No tools match ${quoted(query.trim())}`} />
        )}
        {tools.map((tool) => (
          <ListRow
            key={tool.name}
            as="button"
            label={toolDisplayName(tool.displayName)}
            onClick={() => onPick(tool.name)}
          />
        ))}
      </div>
    </div>
  );
}
