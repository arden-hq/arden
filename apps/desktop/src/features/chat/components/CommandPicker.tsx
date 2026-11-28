import { DESTINATION_ICONS } from "@/components/domain/DestinationLink";
import { useViewStore } from "@/stores/view";
import { parseAppDestinationHref } from "@/lib/navigation/appDestination";
import { useMemo, useRef } from "react";
import {
  CornerDownLeft,
  DollarSign,
  Edit3,
  GitBranch,
  HelpCircle,
  History,
  Layers,
  MessageCircle,
  RotateCcw,
  Sparkles,
  Target,
  Trash2,
  type ArdenIcon
} from "@/components/icons";
import { useOverlayFootprint } from "@/lib/dom/overlayFootprint";
import { ICON } from "@/lib/theme/icons";
import {
  filterCommands,
  mentionEntries,
  useChatTargetList,
  useCommandList,
  type CommandEntry
} from "@/features/chat/lib/commands";
import { PickerRow } from "@/components/ui/PickerRow";
import {
  ComposerPickerFooter,
  ComposerPickerHint,
  ComposerPickerLayout,
  ComposerPickerSection,
  ComposerPickerStatus
} from "@/components/layout/ComposerPickerLayout";
import { quoted } from "@arden-hq/std/count";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { useOnMount } from "@/lib/react/useOnMount";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { MENTION_TRIGGER } from "@/features/chat/lib/composerHelpers";

const BUILTIN_ICONS: Record<string, ArdenIcon> = {
  help: HelpCircle,
  clear: Trash2,
  compact: Layers,
  revert: RotateCcw,
  rename: Edit3,
  branch: GitBranch,
  cost: DollarSign,
  focus: Target
};

function iconFor(entry: CommandEntry): ArdenIcon {
  if (entry.kind === "reference" && entry.reference)
    return DESTINATION_ICONS[
      (parseAppDestinationHref(entry.reference.href) ?? { kind: "home" }).kind
    ];
  if (entry.kind === "builtin") return BUILTIN_ICONS[entry.name] ?? HelpCircle;
  if (entry.kind === "chat") return MessageCircle;
  return Sparkles;
}

export function CommandPicker({
  query,
  trigger,
  onSelect,
  skillsOnly = false,
  referenceTargets = [],
  error
}: {
  referenceTargets?: CommandEntry[] | undefined;
  error?: string | undefined;
  query: string;
  trigger: CommandPickerTrigger;
  onSelect: (entry: CommandEntry) => void;
  skillsOnly?: boolean | undefined;
}): React.JSX.Element {
  const storedIndex = useViewStore((s) => s.commandPickerIndex);
  const setIndex = useViewStore((s) => s.setCommandPickerIndex);
  const setOpen = useViewStore((s) => s.setCommandPickerOpen);
  useOnMount(() => {
    setOpen(true);
    return () => setOpen(false);
  });
  const all = useCommandList();
  const chatTargets = useChatTargetList(trigger === MENTION_TRIGGER.entity ? query : "");
  const filtered = useMemo(() => {
    if (trigger === MENTION_TRIGGER.entity)
      return mentionEntries(
        referenceTargets,
        filterCommands(all, query).filter((entry) => entry.kind === "skill"),
        chatTargets
      );
    const matches = filterCommands(all, query);
    return skillsOnly ? matches.filter((entry) => entry.kind === "skill") : matches;
  }, [all, referenceTargets, chatTargets, query, skillsOnly, trigger]);
  const containerRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  useOverlayFootprint(rootRef, true);

  const sections = useMemo(() => {
    const cut = (title: string, keep: (entry: CommandEntry) => boolean) => ({
      title,
      entries: filtered.filter(keep)
    });
    const isPlace = (entry: CommandEntry) =>
      entry.kind === "reference" && entry.reference?.kind === "place";
    const list =
      trigger === MENTION_TRIGGER.entity
        ? [
            cut("References", (entry) => entry.kind === "reference" && !isPlace(entry)),
            cut("Skills", (entry) => entry.kind === "skill"),
            cut("Places", isPlace),
            cut("Chats", (entry) => entry.kind === "chat")
          ]
        : [
            cut("Commands", (entry) => entry.kind === "builtin"),
            cut("Skills", (entry) => entry.kind === "skill")
          ];
    let startIndex = 0;
    return list
      .filter((section) => section.entries.length > 0)
      .map((section) => {
        const placed = { ...section, startIndex };
        startIndex += section.entries.length;
        return placed;
      });
  }, [filtered, trigger]);

  const index = Math.min(Math.max(storedIndex, 0), Math.max(0, filtered.length - 1));

  const pointed = useRef(false);
  const point = (next: number) => {
    pointed.current = true;
    setIndex(next);
  };
  useAfterLayout(() => {
    if (pointed.current) {
      pointed.current = false;
      return;
    }
    const el = containerRef.current?.querySelector<HTMLElement>(`[data-cmd-idx="${index}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [index]);

  const active = filtered[index];

  return (
    <ComposerPickerLayout ref={rootRef}>
      <EdgeScroll ref={containerRef} look="picker">
        {sections.map((section) => (
          <Section
            key={section.title}
            title={section.title}
            entries={section.entries}
            startIndex={section.startIndex}
            activeIndex={index}
            onSelect={onSelect}
            setIndex={point}
          />
        ))}
      </EdgeScroll>
      {trigger === MENTION_TRIGGER.entity && error && (
        <ComposerPickerStatus>{error}</ComposerPickerStatus>
      )}
      <Footer active={active} trigger={trigger} />
    </ComposerPickerLayout>
  );
}

type CommandPickerTrigger = (typeof MENTION_TRIGGER)[keyof typeof MENTION_TRIGGER];

function Section({
  title,
  entries,
  startIndex,
  activeIndex,
  onSelect,
  setIndex
}: {
  title: string;
  entries: CommandEntry[];
  startIndex: number;
  activeIndex: number;
  onSelect: (entry: CommandEntry) => void;
  setIndex: (i: number) => void;
}) {
  return (
    <ComposerPickerSection title={title}>
      {entries.map((entry, i) => {
        const idx = startIndex + i;
        const Icon = iconFor(entry);
        const active = idx === activeIndex;
        return (
          <PickerRow
            key={entryKey(entry)}
            active={active}
            data-cmd-idx={idx}
            onMouseDown={(e) => {
              e.preventDefault();
              onSelect(entry);
            }}
            onMouseMove={() => setIndex(idx)}
            quiet
            lead={<Icon size={ICON.XS} />}
          >
            {entry.kind === "chat" || entry.kind === "reference" ? (
              <span className="text-fixed-label leading-[calc(1.25/0.875)] font-medium text-ink truncate min-w-0">
                {entry.name}
              </span>
            ) : (
              <span className="font-mono text-fixed-label leading-[calc(1.25/0.875)] font-medium text-ink shrink-0">
                /{entry.name}
              </span>
            )}
            <span
              className="text-fixed-label leading-[calc(1.25/0.875)] text-muted truncate flex-1 min-w-0 text-right"
              title={entry.description}
            >
              {entry.description}
            </span>
          </PickerRow>
        );
      })}
    </ComposerPickerSection>
  );
}

function Footer({ active, trigger }: { active?: CommandEntry | undefined; trigger: "/" | "@" }) {
  if (!active) return null;
  return <PickerFooter action={footerAction(active, trigger)} />;
}

function PickerFooter({ action }: { action: string }): React.JSX.Element {
  return (
    <ComposerPickerFooter>
      <ComposerPickerHint icon={<span className="font-mono">↑↓</span>} label="navigate" />
      <ComposerPickerHint icon={<CornerDownLeft size={ICON.XS} />} label={action} />
      <span>
        <ComposerPickerHint icon={<span className="font-mono">esc</span>} label="dismiss" />
      </span>
    </ComposerPickerFooter>
  );
}

function entryKey(entry: CommandEntry): string | undefined {
  if (entry.kind === "reference") return entry.reference?.href;
  if (entry.kind === "chat") return `chat:${entry.session?.session_id}`;
  return `${entry.kind}:${entry.name}`;
}

type Trigger = (typeof MENTION_TRIGGER)[keyof typeof MENTION_TRIGGER];

function footerAction(active: CommandEntry, trigger: Trigger): string {
  if (trigger === MENTION_TRIGGER.entity) return `reference ${quoted(active.name)}`;
  return `run /${active.name}`;
}

export function PromptHistoryPicker({
  prompts,
  index,
  setIndex,
  onSelect
}: {
  prompts: ReadonlyArray<string>;
  index: number;
  setIndex: (index: number) => void;
  onSelect: (prompt: string) => void;
}): React.JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null);
  useOverlayFootprint(rootRef, true);
  return (
    <ComposerPickerLayout ref={rootRef}>
      <ComposerPickerSection>
        {prompts.map((prompt, i) => (
          <PickerRow
            key={prompt}
            active={i === index}
            onMouseDown={(e) => {
              e.preventDefault();
              onSelect(prompt);
            }}
            onMouseMove={() => setIndex(i)}
            quiet
            lead={<History size={ICON.XS} />}
          >
            <span
              className="text-fixed-label leading-[calc(1.25/0.875)] text-ink truncate min-w-0 flex-1 text-left"
              title={prompt}
            >
              {prompt}
            </span>
          </PickerRow>
        ))}
      </ComposerPickerSection>
      <PickerFooter action="use" />
    </ComposerPickerLayout>
  );
}
