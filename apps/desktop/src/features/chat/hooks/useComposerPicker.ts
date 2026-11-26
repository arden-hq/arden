import { useMemo, useState, type RefObject } from "react";
import { useListNav } from "@/hooks/useListNav";
import { runBuiltinCommand } from "@/actions/builtins";
import { filterEntityReferences, referenceDetail } from "@/lib/navigation/entityReferences";
import { useEntityReferences } from "@/features/chat/lib/useEntityReferences";
import {
  COMMAND_ENTRY_KIND,
  type CommandEntry,
  filterCommands,
  mentionEntries,
  useChatTargetList,
  useCommandList
} from "@/features/chat/lib/commands";
import { MENTION_TRIGGER, mentionQueryAt } from "@/features/chat/lib/composerHelpers";
import {
  caretOffset,
  insertChatMention,
  insertEntityReference,
  insertMention,
  serializeEditor
} from "@/features/chat/lib/mentionEditor";
import type { Skill } from "@arden-hq/protocol/skills";

export interface ComposerPicker {
  mention: ReturnType<typeof mentionQueryAt>;
  query: string | null;
  referenceTargets: CommandEntry[];
  entityError: string | undefined;
  filteredCommands: CommandEntry[];
  pickerOpen: boolean;
  pickerNav: ReturnType<typeof useListNav>;
  applyPickerSelection: (entry: CommandEntry) => void;
  dismiss: () => void;
}

export function useComposerPicker({
  draft,
  caret,
  setCaret,
  setDraft,
  inputRef,
  skills,
  pickerIndex,
  setPickerIndex
}: {
  draft: string;
  caret: number;
  setCaret: (offset: number) => void;
  setDraft: (value: string) => void;
  inputRef: RefObject<HTMLDivElement | null>;
  skills: readonly Skill[];
  pickerIndex: number;
  setPickerIndex: (index: number) => void;
}): ComposerPicker {
  const mention = useMemo(() => mentionQueryAt(draft, caret), [draft, caret]);
  const query = mention?.query ?? null;
  const allCommands = useCommandList();
  const chatTargets = useChatTargetList(
    mention?.trigger === MENTION_TRIGGER.entity ? (query ?? "") : ""
  );
  const entitySearch = useEntityReferences(mention?.trigger === MENTION_TRIGGER.entity);
  const referenceTargets = useMemo(
    (): CommandEntry[] =>
      filterEntityReferences(entitySearch.entries, query ?? "").map((reference) => ({
        kind: "reference",
        name: reference.label,
        description: referenceDetail(reference),
        reference
      })),
    [entitySearch.entries, query]
  );
  const filteredCommands = useMemo(() => {
    if (query === null) return [];
    if (mention?.trigger === MENTION_TRIGGER.entity) {
      return mentionEntries(
        referenceTargets,
        filterCommands(allCommands, query).filter(
          (entry) => entry.kind === COMMAND_ENTRY_KIND.skill
        ),
        chatTargets
      );
    }
    const matches = filterCommands(allCommands, query);
    return mention !== null && mention.start > 0
      ? matches.filter((entry) => entry.kind === COMMAND_ENTRY_KIND.skill)
      : matches;
  }, [allCommands, referenceTargets, chatTargets, mention, query]);
  const [dismissedQuery, setDismissedQuery] = useState<string | null>(null);
  if (query === null && dismissedQuery !== null) setDismissedQuery(null);
  const pickerOpen = query !== null && query !== dismissedQuery && filteredCommands.length > 0;
  function applyPickerSelection(entry: CommandEntry) {
    const el = inputRef.current;
    if (entry.kind === COMMAND_ENTRY_KIND.builtin) {
      setDraft("");
      void runBuiltinCommand(entry.name, "");
      return;
    }
    if (entry.kind === COMMAND_ENTRY_KIND.reference) {
      if (!entry.reference || !el || mention === null) return;
      insertEntityReference(el, mention.start, caret, entry.reference);
      setDraft(serializeEditor(el));
      setCaret(caretOffset(el));
      return;
    }
    if (entry.kind === COMMAND_ENTRY_KIND.chat) {
      if (!entry.session || !el || mention === null) return;
      insertChatMention(el, mention.start, caret, entry.session);
      setDraft(serializeEditor(el));
      setCaret(caretOffset(el));
      return;
    }
    const skill = skills.find((s) => s.name === entry.name);
    if (!skill || !el || mention === null) return;
    insertMention(el, mention.start, caret, skill);
    setDraft(serializeEditor(el));
    setCaret(caretOffset(el));
  }
  const pickerNav = useListNav(
    filteredCommands.length,
    (i) => {
      const entry = filteredCommands[i];
      if (entry) applyPickerSelection(entry);
    },
    { index: pickerIndex, setIndex: setPickerIndex }
  );
  return {
    mention,
    query,
    referenceTargets,
    entityError: entitySearch.error,
    filteredCommands,
    pickerOpen,
    pickerNav,
    applyPickerSelection,
    dismiss: () => setDismissedQuery(query)
  };
}
