import { useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { HeadTrigger, TriggerText } from "@/components/ui/HeadTrigger";
import {
  ContextMenuItem,
  MenuItemDetail,
  MenuItemTitle,
  MenuRowWithClose
} from "@/components/ui/MenuItem";
import { MenuList } from "@/components/ui/MenuList";
import { SiteMark, SiteMarkStack } from "@/components/ui/SiteMark";
import { Tooltip } from "@/components/ui/Tooltip";
import { agentUsesTab, openPages, type OpenPages } from "@/domain/browser/openPages";
import { useRunEngaged } from "@/hooks/useRunEngagement";
import { closeBrowserPages, openBrowserOnNewTab, openBrowserPage } from "@/actions/browserPane";
import { useBrowserState } from "@/hooks/useBrowserState";
import { siteHost } from "@/lib/browser/siteHost";
import { useStore } from "@/stores/index";

const STACKED_MARKS = 3;

export function BrowserPagesControl({
  sessionId
}: {
  sessionId: string | null;
}): React.JSX.Element | null {
  const browser = useBrowserState();
  const engaged = useRunEngaged("browser");
  const open = useMemo(
    () => (browser.active_session_ref === sessionId ? openPages(browser.tabs, engaged) : undefined),
    [browser, sessionId, engaged]
  );
  const paneHidden = useStore((state) => state.browserPaneHidden);
  const hideBrowserPane = useStore((state) => state.hideBrowserPane);
  if (open === undefined) return null;
  const paneOpen =
    browser.available &&
    browser.tabs.length > 0 &&
    !paneHidden &&
    open.pages.some((tab) => tab.selected);
  return (
    <PagesPill
      open={open}
      engaged={engaged}
      paneOpen={paneOpen}
      onToggleSingle={() => (paneOpen ? hideBrowserPane() : openBrowserPage(open.pages[0].tab_ref))}
    />
  );
}

function PagesPill({
  open,
  engaged,
  paneOpen,
  onToggleSingle
}: {
  open: OpenPages;
  engaged: ReadonlySet<string>;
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
          active={many ? menuOpen : paneOpen}
          onClick={many ? () => setMenuOpen((was) => !was) : onToggleSingle}
          lead={
            <SiteMarkStack>
              {open.pages.slice(0, STACKED_MARKS).map((tab) => (
                <SiteMark key={tab.tab_ref} url={tab.url} favicon={tab.favicon_url} />
              ))}
            </SiteMarkStack>
          }
        >
          <TriggerText swapKey={open.label}>
            <span className={clsx("truncate", open.browsing && "dp-running-text")}>
              {open.label}
            </span>
          </TriggerText>
        </HeadTrigger>
      </Tooltip>
      <AnchoredPopover
        open={menuOpen}
        onClose={closeMenu}
        anchor={anchor}
        align="end"
        variant="menu"
        ariaLabel="Open pages"
        menuSize="wide"
      >
        <MenuList
          foot={
            <>
              <ContextMenuItem
                rich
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
                tabIndex={-1}
                onClick={() => {
                  closeBrowserPages(open.pages.map((tab) => tab.tab_ref));
                  closeMenu();
                }}
              >
                Close all
              </ContextMenuItem>
            </>
          }
        >
          {open.pages.map((tab) => (
            <MenuRowWithClose
              key={tab.tab_ref}
              closeLabel={`Close ${tab.title || "page"}`}
              onClose={() => closeBrowserPages([tab.tab_ref])}
              onClick={() => {
                openBrowserPage(tab.tab_ref);
                closeMenu();
              }}
            >
              <SiteMark
                url={tab.url}
                favicon={tab.favicon_url}
                agent={agentUsesTab(tab, engaged)}
              />
              <MenuItemTitle>{tab.title || "New tab"}</MenuItemTitle>
              <MenuItemDetail>{siteHost(tab.url)}</MenuItemDetail>
            </MenuRowWithClose>
          ))}
        </MenuList>
      </AnchoredPopover>
    </>
  );
}
