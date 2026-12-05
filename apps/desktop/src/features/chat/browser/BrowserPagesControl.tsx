import { useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { ChevronDown } from "@/components/icons";
import { HeadTrigger, TriggerText } from "@/components/ui/HeadTrigger";
import { MotionMark } from "@/components/ui/MotionMark";
import { SiteMark, SiteMarkStack } from "@/components/ui/SiteMark";
import { Tooltip } from "@/components/ui/Tooltip";
import { openPages, type OpenPages } from "@/domain/browser/openPages";
import { closeBrowserPages, openBrowserOnNewTab, openBrowserPage } from "@/actions/browserPane";
import { BrowserTabMenu, HostLabel } from "@/components/domain/BrowserTabMenu";
import { useBrowserState } from "@/hooks/useBrowserState";
import { useRunEngaged } from "@/hooks/useRunEngagement";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores/index";

const STACKED_MARKS = 3;

export function BrowserPagesControl({
  sessionId
}: {
  sessionId: string | null;
}): React.JSX.Element | null {
  const browser = useBrowserState();
  const engagedTabs = useRunEngaged("browser");
  const running = useStore((state) => state.running);
  const liveEngaged = running ? engagedTabs : undefined;
  const open = useMemo(
    () =>
      browser.active_session_ref === sessionId ? openPages(browser.tabs, liveEngaged) : undefined,
    [browser, sessionId, liveEngaged]
  );
  const paneHidden = useStore((state) => state.browserPaneHidden);
  const hideBrowserPane = useStore((state) => state.hideBrowserPane);
  if (open === undefined) return null;
  const selected = open.pages.find((tab) => tab.selected);
  const paneOpen =
    browser.available && browser.tabs.length > 0 && !paneHidden && selected !== undefined;
  return (
    <PagesPill
      open={open}
      selectedTabRef={selected?.tab_ref}
      engagedTabRefs={liveEngaged}
      paneOpen={paneOpen}
      onToggleSingle={() => (paneOpen ? hideBrowserPane() : openBrowserPage(open.pages[0].tab_ref))}
    />
  );
}

function PagesPill({
  open,
  selectedTabRef,
  engagedTabRefs,
  paneOpen,
  onToggleSingle
}: {
  open: OpenPages;
  selectedTabRef: string | undefined;
  engagedTabRefs: ReadonlySet<string> | undefined;
  paneOpen: boolean;
  onToggleSingle: () => void;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const many = open.pages.length > 1;
  if (menuOpen && !many) setMenuOpen(false);
  const closeMenu = () => setMenuOpen(false);

  return (
    <>
      <Tooltip label="Browser" disabled={menuOpen}>
        <HeadTrigger
          ref={anchor}
          aria-label={`Browser, ${open.label}`}
          aria-haspopup={many ? "menu" : undefined}
          aria-expanded={many ? menuOpen : undefined}
          aria-pressed={many ? undefined : paneOpen}
          active={many ? menuOpen : paneOpen}
          onClick={many ? () => setMenuOpen((was) => !was) : onToggleSingle}
          lead={
            open.browsing ? (
              <MotionMark motion="relay" size={ICON.XS} />
            ) : (
              <SiteMarkStack>
                {open.pages.slice(0, STACKED_MARKS).map((tab) => (
                  <SiteMark key={tab.tab_ref} url={tab.url} favicon={tab.favicon_url} />
                ))}
              </SiteMarkStack>
            )
          }
        >
          <TriggerText swapKey={open.label}>
            {many ? (
              <span
                className={clsx(
                  "truncate tabular-nums",
                  open.browsing ? "dp-running-text text-ink" : "text-muted"
                )}
              >
                {open.label}
              </span>
            ) : (
              <HostLabel host={open.label} working={open.browsing} />
            )}
          </TriggerText>
          {many && <ChevronDown size={ICON.XS} className="shrink-0 text-muted" aria-hidden />}
        </HeadTrigger>
      </Tooltip>
      <BrowserTabMenu
        open={menuOpen}
        onClose={closeMenu}
        anchor={anchor}
        tabs={open.pages}
        selectedTabRef={selectedTabRef}
        engagedTabRefs={engagedTabRefs}
        onSelect={(tabRef) => openBrowserPage(tabRef)}
        onCloseTabs={(refs) => closeBrowserPages([...refs])}
        onNewTab={() => void openBrowserOnNewTab()}
      />
    </>
  );
}
