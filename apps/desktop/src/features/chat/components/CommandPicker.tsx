import { DESTINATION_ICONS } from "@/components/domain/DestinationLink";
import { Spinner } from "@/components/ui/Spinner";
import { useViewStore } from "@/stores/view";
import { parseAppDestinationHref } from "@/lib/navigation/appDestination";
import { useEffect, useMemo, useRef } from "react";
import {
  CornerDownLeft,
  DollarSign,
  Edit3,
  GitBranch,
  HelpCircle,
  Layers,
  MessageCircle,
  Notebook01,
  RotateCcw,
  Sparkles,
  Target,
  Trash2,
  type ArdenIcon
} from "@/components/icons";
import { useOverlayFootprint } from "@/lib/dom/overlayStack";
import { ICON } from "@/lib/theme/icons";
import {
  filterCommands,
  mentionEntries,
  useChatTargetList,
  useCommandList,
  type CommandEntry
} from "@/features/chat/lib/commands";
import type { RecipeSkill } from "@/lib/recipes/blanks";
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
  if (entry.kind === "recipe") return Notebook01;
  return Sparkles;
}

export function CommandPicker({
  query,
  trigger,
  onSelect,
  skillsOnly = false,
  referenceTargets = [],
  loading = false,
  error
}: {
  referenceTargets?: CommandEntry[] | undefined;
  loading?: boolean | undefined;
  error?: string | undefined;
  query: string;
  trigger: "/" | "@";
  onSelect: (entry: CommandEntry) => void;
  skillsOnly?: boolean | undefined;
}) {
  const open = useViewStore((s) => s.commandPickerOpen);
  const index = useViewStore((s) => s.commandPickerIndex);
  const setIndex = useViewStore((s) => s.setCommandPickerIndex);
  const all = useCommandList();
  const chatTargets = useChatTargetList(trigger === "@" ? query : "");
  const filtered = useMemo(() => {
    if (trigger === "@")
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
  useOverlayFootprint(rootRef, open);

  const sections = useMemo(() => {
    const cut = (title: string, keep: (entry: CommandEntry) => boolean) => ({
      title,
      entries: filtered.filter(keep)
    });
    const isPlace = (entry: CommandEntry) =>
      entry.kind === "reference" && entry.reference?.kind === "place";
    const list =
      trigger === "@"
        ? [
            cut("References", (entry) => entry.kind === "reference" && !isPlace(entry)),
            cut("Skills", (entry) => entry.kind === "skill"),
            cut("Places", isPlace),
            cut("Chats", (entry) => entry.kind === "chat")
          ]
        : [
            cut("Recipes", (entry) => entry.kind === "recipe"),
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

  useEffect(() => {
    if (index >= filtered.length && filtered.length > 0) setIndex(filtered.length - 1);
    if (index < 0) setIndex(0);
  }, [filtered.length, index, setIndex]);

  // A row the pointer picked is already under the pointer. Scrolling to it would
  // slide the next row under the pointer and pick that one: the list runs away.
  const pointed = useRef(false);
  const point = (next: number) => {
    pointed.current = true;
    setIndex(next);
  };
  useEffect(() => {
    if (pointed.current) {
      pointed.current = false;
      return;
    }
    const el = containerRef.current?.querySelector<HTMLElement>(`[data-cmd-idx="${index}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [index]);

  if (!open) return null;

  const active = filtered[index];

  return (
    <ComposerPickerLayout ref={rootRef}>
      <EdgeScroll ref={containerRef} className="composer-picker-scroll scroll-thin">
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
      {/* No row for "loading" while the list already has rows: it showed for a
          moment under the list and then left, so the picker jumped. */}
      {trigger === "@" && (error || filtered.length === 0) && (
        <ComposerPickerStatus loading={loading}>
          {loading ? <Spinner /> : error || "No matching references"}
        </ComposerPickerStatus>
      )}
      <Footer active={active} trigger={trigger} />
    </ComposerPickerLayout>
  );
}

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
        if (entry.recipe) {
          return (
            <PickerRow
              key={`recipe:${entry.name}`}
              active={active}
              data-cmd-idx={idx}
              onMouseDown={(e) => {
                e.preventDefault();
                onSelect(entry);
              }}
              onMouseMove={() => setIndex(idx)}
              density="tall"
              lead={<Icon size={ICON.XS} />}
              label={entry.recipe.recipe.title}
              detail={<span title={entry.description}>{entry.description}</span>}
              meta={recipeSource(entry.recipe)}
            />
          );
        }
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
              <span className="text-sm font-medium text-ink truncate min-w-0">{entry.name}</span>
            ) : (
              <span className="font-mono text-sm font-medium text-ink shrink-0">/{entry.name}</span>
            )}
            <span
              className="text-sm text-muted truncate flex-1 min-w-0 text-right"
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

function recipeSource(recipe: RecipeSkill): string {
  if (recipe.builtin) return "Built in";
  return recipe.recipe.space_id === null ? "Saved" : "Saved here";
}

function Footer({ active, trigger }: { active?: CommandEntry | undefined; trigger: "/" | "@" }) {
  if (!active) return null;
  return <PickerFooter action={footerAction(active, trigger)} />;
}

export function PickerFooter({ action }: { action: string }) {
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

function footerAction(active: CommandEntry, trigger: "/" | "@"): string {
  if (trigger === "@") return `reference ${quoted(active.name)}`;
  if (active.recipe) return `use ${quoted(active.recipe.recipe.title)}`;
  return `run /${active.name}`;
}
