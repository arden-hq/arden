import { useRef, useState } from "react";
import clsx from "clsx";
import { X } from "@/components/icons";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Button } from "@/components/ui/Button";
import { ContextMenuItem } from "@/components/ui/MenuItem";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { SiteMark } from "@/components/ui/SiteMark";
import { Tooltip } from "@/components/ui/Tooltip";
import { agentUsesTab, type OpenPages } from "@/domain/browser/openPages";
import { useRunEngaged } from "@/hooks/useRunEngagement";
import { closeBrowserPages, openBrowserOnNewTab, openBrowserPage } from "@/actions/browserPane";
import { HeaderPanelButton } from "@/features/chat/components/HeaderPanelButton";
import { useOpenPages } from "./useOpenPages";
import { useBrowserState } from "@/hooks/useBrowserState";
import { siteHost } from "@/lib/browser/siteHost";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores/index";
import "./pages-control.css";

const STACKED_MARKS = 3;

export function BrowserPagesControl({
  sessionId
}: {
  sessionId: string | null;
}): React.JSX.Element | null {
  const open = useOpenPages(sessionId);
  const browserHasTabs = useBrowserState((state) => state.available && state.tabs.length > 0);
  const paneHidden = useStore((state) => state.browserPaneHidden);
  const hideBrowserPane = useStore((state) => state.hideBrowserPane);
  if (open === undefined) return null;
  const paneOpen = browserHasTabs && !paneHidden && open.pages.some((tab) => tab.selected);
  return (
    <PagesPill
      open={open}
      paneOpen={paneOpen}
      onToggleSingle={() => (paneOpen ? hideBrowserPane() : openBrowserPage(open.pages[0].tab_ref))}
    />
  );
}

function PagesPill({
  open,
  paneOpen,
  onToggleSingle
}: {
  open: OpenPages;
  paneOpen: boolean;
  onToggleSingle: () => void;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const engaged = useRunEngaged("browser");
  const many = open.pages.length > 1;
  if (menuOpen && !many) setMenuOpen(false);
  const closeMenu = () => setMenuOpen(false);

  return (
    <>
      <Tooltip label="Browser" disabled={menuOpen}>
        <HeaderPanelButton
          ref={anchor}
          className="chat-pages-pill"
          aria-label={`Browser, ${open.label}`}
          aria-haspopup={many ? "menu" : undefined}
          aria-expanded={many ? menuOpen : undefined}
          active={many ? menuOpen : paneOpen}
          onClick={many ? () => setMenuOpen((was) => !was) : onToggleSingle}
        >
          <span className="chat-pages-pill__marks">
            {open.pages.slice(0, STACKED_MARKS).map((tab) => (
              <SiteMark key={tab.tab_ref} url={tab.url} favicon={tab.favicon_url} />
            ))}
          </span>
          <BlurSwap swapKey={open.label} className="chat-pages-pill__text">
            <span className={clsx("truncate", open.browsing && "dp-running-text")}>
              {open.label}
            </span>
          </BlurSwap>
        </HeaderPanelButton>
      </Tooltip>
      <AnchoredPopover
        open={menuOpen}
        onClose={closeMenu}
        anchor={anchor}
        align="end"
        variant="menu"
        ariaLabel="Open pages"
        className="chat-pages-menu"
      >
        <div className="chat-pages-menu__scroll">
          <EdgeScroll className="chat-pages-menu__list scroll-thin">
            {open.pages.map((tab) => (
              <div key={tab.tab_ref} className="chat-pages-row" role="none" data-reveal-scope>
                <ContextMenuItem
                  rich
                  role="menuitem"
                  tabIndex={-1}
                  aria-keyshortcuts="Delete"
                  className="chat-pages-row__open"
                  onClick={() => {
                    openBrowserPage(tab.tab_ref);
                    closeMenu();
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Delete" || event.key === "Backspace") {
                      event.preventDefault();
                      focusNeighbour(event.currentTarget);
                      closeBrowserPages([tab.tab_ref]);
                    }
                  }}
                >
                  <SiteMark
                    url={tab.url}
                    favicon={tab.favicon_url}
                    agent={agentUsesTab(tab, engaged)}
                  />
                  <span className="chat-pages-row__title">{tab.title || "New tab"}</span>
                  <span className="chat-pages-row__host">{siteHost(tab.url)}</span>
                </ContextMenuItem>
                <Button
                  iconOnly
                  size="2xs"
                  iconTone="faint"
                  className="chat-pages-row__close"
                  data-reveal
                  tabIndex={-1}
                  aria-label={`Close ${tab.title || "page"}`}
                  title="Close page"
                  onClick={() => closeBrowserPages([tab.tab_ref])}
                >
                  <X size={ICON.XS} aria-hidden />
                </Button>
              </div>
            ))}
          </EdgeScroll>
        </div>
        <div className="chat-pages-menu__foot" role="none">
          <ContextMenuItem
            rich
            role="menuitem"
            tabIndex={-1}
            onClick={() => {
              void openBrowserOnNewTab();
              closeMenu();
            }}
          >
            New tab
          </ContextMenuItem>
          <ContextMenuItem
            rich
            role="menuitem"
            tabIndex={-1}
            onClick={() => {
              closeBrowserPages(open.pages.map((tab) => tab.tab_ref));
              closeMenu();
            }}
          >
            Close all
          </ContextMenuItem>
        </div>
      </AnchoredPopover>
    </>
  );
}

function focusNeighbour(row: HTMLElement): void {
  const list = row.closest(".chat-pages-menu__list");
  const rows = [...(list?.querySelectorAll<HTMLElement>(".chat-pages-row__open") ?? [])];
  const at = rows.indexOf(row);
  (rows[at + 1] ?? rows[at - 1])?.focus();
}
