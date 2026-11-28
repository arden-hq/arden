import { useRef, useState, type RefObject } from "react";
import clsx from "clsx";
import { openFeedback } from "@/actions/feedback";
import { navigateToPanel } from "@/actions/navigation";
import { shortcutLabel } from "@/lib/shell/shortcuts";
import { ArdenMark } from "@/components/brand/ArdenMark";
import {
  AlertCircle,
  BookOpen01,
  Check,
  MessageSquare,
  Moon02,
  RefreshCw,
  Settings as SettingsIcon,
  Sun,
  TimeSchedule
} from "@/components/icons";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { ContextMenuItem, MenuItemScope } from "@/components/ui/MenuItem";
import { DynamicIconSwap, IconSwap } from "@/components/ui/IconSwap";
import { RailRow } from "@/components/workspace/RailRow";
import { Spinner } from "@/components/ui/Spinner";
import { Tooltip } from "@/components/ui/Tooltip";
import { CORNER } from "@/components/layout/corners";
import { Button } from "@/components/ui/Button";
import { Disclosure } from "@/components/ui/Disclosure";
import { ROW_LIST_HAIRLINES } from "@/components/ui/ListRow";
import { Meter, MeterField } from "@/components/ui/Meter";
import { useIsDark } from "@/components/domain/ThemeToggle";
import { useTimeTicker } from "@/hooks/useTimeTicker";
import { ICON } from "@/lib/theme/icons";
import { resetPhrase, stopPercent, windowName } from "@/lib/planLimits";
import { releaseDay, type ReleaseNotes, type UpdateNotes } from "@/lib/desktop/whatsNew";
import { useStore, type ThemeChoice } from "@/stores";
import { usePlanLimitsStore } from "@/stores/plan-limits";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { actOnUpdate, useUpdateState } from "@/lib/desktop/appUpdate";
import { useReleaseHistory } from "@/lib/desktop/releaseHistory";
import { StatusMark } from "@/components/ui/StatusMark";
import { SIDEBAR_DOCK_SIDE, THEME_CHOICE } from "@/stores/pref-types";

const NEXT_THEME: Record<ThemeChoice, ThemeChoice> = {
  dark: THEME_CHOICE.light,
  light: THEME_CHOICE.system,
  system: THEME_CHOICE.dark
};

const THEME_LABEL: Record<ThemeChoice, string> = { dark: "Dark", light: "Light", system: "System" };

const MENU_GROUP = "app-menu";
const MENU_TOUR = "settings automations memory";

const UPDATE_ICON = {
  refresh: RefreshCw,
  check: Check,
  alert: AlertCircle
} as const satisfies Record<UpdateStatus["row"]["icon"], unknown>;

export function AppMenu({
  compact = false
}: { readonly compact?: boolean } = {}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [changelog, setChangelog] = useState(false);
  if (!open && changelog) setChangelog(false);
  const history = useReleaseHistory();
  const versionLine = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const mark = useRef<HTMLButtonElement>(null);
  const openPanel = useStore((s) => s.openPanel);
  const theme = useStore((s) => s.prefs.theme);
  const dockSide = useStore((s) => s.prefs.sidebarDock.side);
  const setPref = useStore((s) => s.setPref);
  const isDark = useIsDark();
  const { state: updateState, row: update } = useUpdateState();
  const readyLine =
    updateState.kind === "ready"
      ? `Arden ${updateState.version} is ready. Restart to update`
      : undefined;

  return (
    <div
      ref={anchor}
      className={compact ? "sidebar-card__app contents" : "flex min-w-0 flex-1 items-center gap-1"}
      data-tour={compact ? undefined : MENU_TOUR}
    >
      {compact ? (
        <Button
          iconOnly
          ref={mark}
          className="sidebar-card__button relative grid size-[var(--control-size-lg)] flex-none place-items-center rounded-icon text-muted cursor-[inherit] hover:text-ink hover:bg-[var(--state-hover-bg)]"
          data-tour={MENU_TOUR}
          title={readyLine ?? "Arden"}
          tooltipSide={dockSide === SIDEBAR_DOCK_SIDE.left ? "right" : "left"}
          tooltipDisabled={open}
          aria-expanded={open}
          active={open}
          onClick={() => setOpen((current) => !current)}
        >
          <ArdenMark size={ICON.LG} />
          {readyLine !== undefined && (
            <StatusMark kind="dot" tone="accent" ringed className="absolute top-0.75 right-0.75" />
          )}
        </Button>
      ) : (
        <>
          <RailRow
            kind="nav"
            className="flex-1"
            mark={<ArdenMark size={ICON.MD} />}
            label="Arden"
            active={open}
            onClick={() => setOpen((current) => !current)}
          />
          <UpdatePill />
        </>
      )}
      <AnchoredPopover
        open={open}
        onClose={() => setOpen(false)}
        anchor={compact ? mark : anchor}
        align="start"
        side={compact ? "inline" : "block"}
        matchAnchorWidth={!compact}
        variant="menu"
        ariaLabel="Arden"
        className="w-62! min-w-45!"
        dismissGroup={MENU_GROUP}
      >
        <MenuItemScope appearance="rail">
          <div
            ref={versionLine}
            className="flex min-h-[var(--control-size-sm)] items-center justify-between gap-2 py-1.5 px-2 text-muted text-xs"
          >
            <span>Arden {__APP_VERSION__}</span>
            {history.length > 0 && (
              <button
                type="button"
                className="p-0 border-0 rounded-mark bg-none text-inherit [font:inherit] underline decoration-transparent underline-offset-[2px] cursor-default transition-[color,text-decoration-color] duration-fast ease-out hover:text-ink aria-[expanded=true]:text-ink hover:decoration-[color-mix(in_oklab,var(--ink)_35%,transparent)]"
                aria-haspopup="dialog"
                aria-expanded={changelog}
                onClick={() => setChangelog((current) => !current)}
              >
                What’s new
              </button>
            )}
          </div>
          <ContextMenuItem
            role="menuitem"
            tabIndex={-1}
            data-attention={update.attention || undefined}
            data-tone={update.icon === "alert" ? "danger" : undefined}
            leading={
              <span
                className={clsx(
                  "inline-grid place-items-center leading-none",
                  update.icon === "alert" && "text-bad",
                  update.icon !== "alert" && update.attention && "text-accent"
                )}
              >
                <DynamicIconSwap swapKey={update.icon}>
                  <UpdateIcon icon={update.icon} busy={update.busy} />
                </DynamicIconSwap>
              </span>
            }
            trailing={
              update.trailing === undefined ? undefined : (
                <span
                  className="flex-none text-muted tabular-nums whitespace-nowrap"
                  data-action={update.trailingAction || undefined}
                >
                  {update.trailing}
                </span>
              )
            }
            disabled={!update.enabled}
            title={update.enabled ? update.title : undefined}
            onClick={() => {
              void actOnUpdate("row");
            }}
          >
            <BlurSwap swapKey={update.label} className="block! truncate">
              {update.label}
            </BlurSwap>
            {update.enabled || update.title === undefined ? null : (
              <span className="block text-muted text-xs">{update.title}</span>
            )}
          </ContextMenuItem>
          <ContextMenuItem
            role="menuitem"
            tabIndex={-1}
            leading={<TimeSchedule size={ICON.SM} aria-hidden />}
            shortcut={shortcutLabel("openAutomations")}
            onClick={() => {
              setOpen(false);
              void navigateToPanel("automations");
            }}
          >
            Automations
          </ContextMenuItem>
          <ContextMenuItem
            role="menuitem"
            tabIndex={-1}
            leading={<BookOpen01 size={ICON.SM} aria-hidden />}
            shortcut={shortcutLabel("openMemory")}
            onClick={() => {
              setOpen(false);
              void navigateToPanel("memory");
            }}
          >
            Memory
          </ContextMenuItem>
          <div
            className="flex-none h-0 mt-[calc(-1*var(--list-gap))] border-0 bg-none"
            role="separator"
          />
          <AppMenuPlan
            onOpen={() => {
              setOpen(false);
              openPanel({ panel: "settings", tab: "usage" });
            }}
          />
          <ContextMenuItem
            role="menuitem"
            tabIndex={-1}
            leading={
              <IconSwap
                state={isDark ? "b" : "a"}
                iconA={<Sun size={ICON.SM} />}
                iconB={<Moon02 size={ICON.SM} />}
              />
            }
            trailing={
              <span className="pl-3 flex-none text-muted text-metadata tabular-nums">
                {THEME_LABEL[theme]}
              </span>
            }
            onClick={() => setPref("theme", NEXT_THEME[theme])}
          >
            Theme
          </ContextMenuItem>
          <ContextMenuItem
            role="menuitem"
            tabIndex={-1}
            leading={<MessageSquare size={ICON.SM} aria-hidden />}
            onClick={() => {
              setOpen(false);
              openFeedback();
            }}
          >
            Send feedback
          </ContextMenuItem>
          <div
            className="flex-none h-0 mt-[calc(-1*var(--list-gap))] border-0 bg-none"
            role="separator"
          />
          <ContextMenuItem
            role="menuitem"
            tabIndex={-1}
            leading={<SettingsIcon size={ICON.SM} aria-hidden />}
            aria-keyshortcuts="Meta+,"
            shortcut="⌘,"
            onClick={() => {
              setOpen(false);
              openPanel({ panel: "settings", tab: null });
            }}
          >
            Settings
          </ContextMenuItem>
        </MenuItemScope>
      </AnchoredPopover>
      <ReleaseChangelog
        open={changelog}
        onClose={() => setChangelog(false)}
        anchor={versionLine}
        history={history}
        installed={__APP_VERSION__}
        dismissGroup={MENU_GROUP}
      />
    </div>
  );
}

function UpdateIcon({
  icon,
  busy
}: {
  readonly icon: UpdateStatus["row"]["icon"];
  readonly busy: boolean;
}) {
  const Glyph = UPDATE_ICON[icon];
  return <Glyph size={ICON.SM} spin={busy ? "loader" : undefined} aria-hidden />;
}

function AppMenuPlan({ onOpen }: { onOpen: () => void }) {
  const plan = usePlanLimitsStore((state) => state.report?.plans[0]);
  const arden = usePlanLimitsStore((state) =>
    state.settings === null ? null : stopPercent(state.settings.arden_limit)
  );
  const now = useTimeTicker(60_000);
  if (plan === undefined || plan.windows.length === 0) return null;
  return (
    <>
      {plan.windows.map((window) => {
        const used = Math.min(100, Math.round(window.used_percent));
        const stopped = arden !== null && used >= arden;
        return (
          <ContextMenuItem
            key={window.window_seconds}
            role="menuitem"
            tabIndex={-1}
            rich
            onClick={onOpen}
          >
            <MeterField
              label={`Codex ${windowName(window)}`}
              readout={used >= 100 ? "Used up" : `${used}%`}
            >
              <Meter
                value={used}
                tone="level"
                role="meter"
                label={`Codex ${windowName(window)} limit used`}
              />
            </MeterField>
            <span className="text-muted text-xs whitespace-nowrap">
              {stopped && used < 100 ? "Arden stopped. " : ""}Resets{" "}
              {resetPhrase(window.resets_at, now)}
            </span>
          </ContextMenuItem>
        );
      })}
      <div
        className="flex-none h-0 mt-[calc(-1*var(--list-gap))] border-0 bg-none"
        role="separator"
      />
    </>
  );
}

function ReleaseChangelog({
  open,
  onClose,
  anchor,
  history,
  installed,
  dismissGroup
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly anchor: RefObject<HTMLElement | null>;
  readonly history: readonly ReleaseNotes[];
  readonly installed: string;
  readonly dismissGroup: string;
}) {
  return (
    <AnchoredPopover
      open={open}
      onClose={onClose}
      anchor={anchor}
      side="inline"
      role="dialog"
      size="md"
      title="What’s new"
      cap="24.5rem"
      dismissGroup={dismissGroup}
    >
      <div className={ROW_LIST_HAIRLINES}>
        {history.map((notes) => (
          <ReleaseDisclosure
            key={notes.version}
            notes={notes}
            installed={notes.version === installed}
          />
        ))}
      </div>
    </AnchoredPopover>
  );
}

function ReleaseDisclosure({
  notes,
  installed
}: {
  readonly notes: ReleaseNotes;
  readonly installed: boolean;
}) {
  const [expanded, setExpanded] = useState(installed);
  const day = releaseDay(notes.date);
  return (
    <section data-row-group="">
      <Disclosure
        density="regular"
        label={notes.version}
        meta={<time dateTime={notes.date}>{installed ? `Installed, ${day}` : day}</time>}
        open={expanded}
        onOpenChange={setExpanded}
        bodyClassName="pt-1 pb-2.5"
      >
        <ReleaseNotesLists notes={notes} />
      </Disclosure>
    </section>
  );
}

function UpdatePill() {
  const { state, row } = useUpdateState();
  if (state.kind !== "ready" && state.kind !== "restarting") return null;
  const restarting = state.kind === "restarting";
  const notes = state.kind === "ready" ? state.notes : undefined;
  const hasNotes = notes !== undefined && (notes.new.length > 0 || notes.fixed.length > 0);
  return (
    <Tooltip
      label={
        hasNotes ? (
          <UpdateNotesCard version={state.version} notes={notes} />
        ) : (
          `Arden ${state.version} is ready. Restart to update`
        )
      }
      side="top"
      align={hasNotes ? "end" : "center"}
      className={
        hasNotes
          ? "grid! w-61! max-w-none! gap-3 p-3! border border-line rounded-menu! text-ink! bg-[var(--floating)]! shadow-pop! text-sm!"
          : undefined
      }
      disabled={restarting}
    >
      <button
        type="button"
        className="inline-flex h-[var(--workspace-rail-nav-row-height)] flex-none items-center px-2.5 text-accent-strong bg-accent-soft [font:var(--weight-medium)_var(--text-label)/1_var(--sans)] whitespace-nowrap hover:not-disabled:bg-[color-mix(in_oklab,var(--accent)_20%,transparent)] [&:disabled]:cursor-default [&:disabled]:opacity-100 [&_:not(.icon-spin)>svg]:mr-1.5"
        {...CORNER.row}
        aria-label={`Restart to update to Arden ${state.version}`}
        disabled={restarting}
        onClick={() => void actOnUpdate("row")}
      >
        <BlurSwap swapKey={restarting ? row.label : "update"}>
          {restarting ? (
            <>
              <Spinner size={ICON.XS} tone="current" delay={false} className="mr-1.5" />
              {row.label}
            </>
          ) : (
            <>
              <RefreshCw size={ICON.SM} aria-hidden />
              Update
            </>
          )}
        </BlurSwap>
      </button>
    </Tooltip>
  );
}

function UpdateNotesCard({
  version,
  notes
}: {
  readonly version: string;
  readonly notes: UpdateNotes;
}) {
  return (
    <>
      <div className="flex items-baseline justify-between gap-3 whitespace-nowrap [&_strong]:text-ink [&_strong]:[font:var(--weight-medium)_var(--text-label)/20px_var(--sans)] [&_time]:text-muted [&_time]:[font:var(--type-meta-strong)]">
        <strong>Arden {version} is ready</strong>
        {notes.date !== undefined && <time dateTime={notes.date}>{releaseDay(notes.date)}</time>}
      </div>
      <ReleaseNotesLists notes={notes} />
      <div className="pt-2 border-t border-line text-muted [font:var(--type-meta)]">
        Click Update to restart
      </div>
    </>
  );
}

function ReleaseNotesLists({
  notes
}: {
  readonly notes: { readonly new: readonly string[]; readonly fixed: readonly string[] };
}) {
  const sections = [
    { name: "New", items: notes.new },
    { name: "Fixed", items: notes.fixed }
  ].filter((section) => section.items.length > 0);
  return (
    <div className="grid gap-2">
      {sections.map((section) => (
        <section key={section.name}>
          <h3 className="my-0 text-muted [font:var(--type-meta)] font-medium">{section.name}</h3>
          <ul className="mt-1 mb-0 mx-0 p-0 list-none grid gap-1.5">
            {section.items.map((item) => (
              <li
                key={item}
                className="relative pl-3.5 text-ink-soft font-normal text-sm leading-5 text-pretty before:content-[''] before:absolute before:left-0.5 before:top-2.25 before:size-1 before:rounded-full before:bg-muted"
              >
                {item}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
