import { openProcesses } from "@/stores/processes";
import { useRef, useState } from "react";
import { openFeedback } from "@/actions/feedback";
import { navigateToPanel } from "@/actions/navigation";
import { shortcutLabel } from "@/lib/shell/shortcuts";
import { ArdenMark } from "@/components/brand/ArdenMark";
import {
  AlertCircle,
  BookOpen01,
  Check,
  MessageSquare,
  Monitor,
  Moon02,
  RefreshCw,
  Settings as SettingsIcon,
  Sun,
  TimeSchedule
} from "@/components/icons";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { ContextMenuItem, MenuItemScope } from "@/components/ui/MenuItem";
import { DynamicIconSwap, IconSwap } from "@/components/ui/IconSwap";
import { NavRow } from "@/components/workspace/NavRow";
import { UpdatePill } from "@/components/workspace/UpdatePill";
import { AppMenuPlan } from "@/components/workspace/AppMenuPlan";
import { ReleaseChangelog } from "@/components/workspace/ReleaseChangelog";
import { Button } from "@/components/ui/Button";
import { useIsDark } from "@/components/domain/ThemeToggle";
import { ICON } from "@/lib/theme/icons";
import { useStore, type ThemeChoice } from "@/stores";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { actOnUpdate, useUpdateState } from "@/lib/desktop/appUpdate";
import { useReleaseHistory } from "@/lib/desktop/releaseHistory";
import { StatusMark } from "@/components/ui/StatusMark";

const NEXT_THEME = { dark: "light", light: "system", system: "dark" } as const satisfies Record<
  ThemeChoice,
  ThemeChoice
>;
const THEME_LABEL = { dark: "Dark", light: "Light", system: "System" } as const;

const MENU_GROUP = "app-menu";
/** The tour stops this menu answers: Settings, and the two pages it opens. */
const MENU_TOUR = "settings automations memory";

const UPDATE_ICON = {
  refresh: RefreshCw,
  check: Check,
  alert: AlertCircle
} as const satisfies Record<UpdateStatus["row"]["icon"], unknown>;

export function AppMenu({ compact = false }: { readonly compact?: boolean } = {}) {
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
      className={compact ? "sidebar-card__app" : "workspace-rail__app-trigger"}
      data-tour={compact ? undefined : MENU_TOUR}
    >
      {/* On the collapsed card the row is its mark alone, and the menu opens
          beside the card rather than under it. */}
      {compact ? (
        <Button
          iconOnly
          ref={mark}
          className="sidebar-card__button"
          data-tour={MENU_TOUR}
          title={readyLine ?? "Arden"}
          tooltipSide={dockSide === "left" ? "right" : "left"}
          tooltipDisabled={open}
          aria-expanded={open}
          active={open}
          onClick={() => setOpen((current) => !current)}
        >
          <ArdenMark size={ICON.LG} />
          {readyLine !== undefined && (
            <StatusMark
              kind="dot"
              tone="accent"
              ringed
              className="absolute top-[0.1875rem] right-[0.1875rem]"
            />
          )}
        </Button>
      ) : (
        <>
          <NavRow
            icon={<ArdenMark size={ICON.MD} />}
            label="Arden"
            active={open}
            onClick={() => setOpen((current) => !current)}
          />
          {/* Inside the anchor, so the menu's right edge is the pill's. */}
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
        className="app-menu"
        dismissGroup={MENU_GROUP}
      >
        <MenuItemScope appearance="rail">
          <div ref={versionLine} className="app-menu__version">
            <span>Arden {__APP_VERSION__}</span>
            {history.length > 0 && (
              <button
                type="button"
                className="app-menu__whats-new"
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
            className="app-menu__update"
            data-attention={update.attention || undefined}
            data-tone={update.icon === "alert" ? "danger" : undefined}
            leading={
              <span className="app-menu__update-icon">
                <DynamicIconSwap swapKey={update.icon}>
                  <UpdateIcon icon={update.icon} busy={update.busy} />
                </DynamicIconSwap>
              </span>
            }
            trailing={
              update.trailing === undefined ? undefined : (
                <span
                  className="app-menu__update-trailing"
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
            <BlurSwap swapKey={update.label} className="app-menu__update-label">
              {update.label}
            </BlurSwap>
            {/* Why the row is off (development) is read, not hovered: a
              disabled button's tooltip never shows. */}
            {update.enabled || update.title === undefined ? null : (
              <span className="app-menu__update-hint">{update.title}</span>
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
          <div className="arden-context-menu__separator" role="separator" />
          <ContextMenuItem
            role="menuitem"
            tabIndex={-1}
            leading={<Monitor size={ICON.SM} aria-hidden />}
            onClick={() => {
              setOpen(false);
              openProcesses();
            }}
          >
            Processes
          </ContextMenuItem>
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
            trailing={<span className="arden-context-menu__value">{THEME_LABEL[theme]}</span>}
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
          <div className="arden-context-menu__separator" role="separator" />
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
