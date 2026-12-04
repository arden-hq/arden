import { useMemo, useState, type RefObject } from "react";
import clsx from "clsx";
import { Plus } from "@/components/icons";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { Button } from "@/components/ui/Button";
import { type ContextMenuPosition } from "@/components/ui/ContextMenu";
import { MenuItemDetail, MenuItemTitle, MenuRowWithClose } from "@/components/ui/MenuItem";
import { MenuList } from "@/components/ui/MenuList";
import { MotionMark } from "@/components/ui/MotionMark";
import { SearchInput } from "@/components/ui/SearchInput";
import { SiteMark } from "@/components/ui/SiteMark";
import { Spinner } from "@/components/ui/Spinner";
import { EmptyLine } from "@/components/ui/EmptyLine";
import { menuAtPointer } from "@/components/ui/rowMenu";
import { tabStatus } from "@/domain/browser/openPages";
import { siteHost, splitHost } from "@/lib/browser/siteHost";
import { ICON } from "@/lib/theme/icons";

const FILTER_THRESHOLD = 8;

function tabDetail(tab: BrowserTab, status: ReturnType<typeof tabStatus>): string {
  const host = siteHost(tab.url);
  if (status.kind === "working") return status.action ?? host;
  return host;
}

export function HostLabel({
  host,
  muted = false,
  working = false,
  className
}: {
  readonly host: string;
  readonly muted?: boolean | undefined;
  readonly working?: boolean | undefined;
  readonly className?: string | undefined;
}): React.JSX.Element {
  const { head, tail } = splitHost(host);
  return (
    <span className={clsx("truncate", working && "dp-running-text", className)}>
      <span className={clsx(!working && (muted ? "text-muted" : "text-ink"))}>{head}</span>
      {tail !== "" && <span className={clsx(!working && "text-muted")}>{tail}</span>}
    </span>
  );
}

export function BrowserTabMark({
  tab,
  engaged = false
}: {
  readonly tab: BrowserTab;
  readonly engaged?: boolean | undefined;
}): React.JSX.Element {
  const status = tabStatus(tab, engaged);
  switch (status.kind) {
    case "working":
      return <MotionMark motion="relay" size={ICON.XS} />;
    case "loading":
      return <Spinner size={ICON.XS} delay={false} />;
    case "sleeping":
      return (
        <span className="inline-flex opacity-45">
          <SiteMark url={tab.url} favicon={tab.favicon_url} />
        </span>
      );
    case "error":
    case "user":
    case "idle":
      return <SiteMark url={tab.url} favicon={tab.favicon_url} />;
  }
}

export function BrowserTabMenu({
  open,
  onClose,
  anchor,
  tabs,
  selectedTabRef,
  engagedTabRefs,
  onSelect,
  onCloseTabs,
  onNewTab,
  onTabContextMenu
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly anchor: RefObject<HTMLElement | null>;
  readonly tabs: readonly BrowserTab[];
  readonly selectedTabRef?: string | undefined;
  readonly engagedTabRefs?: ReadonlySet<string> | undefined;
  readonly onSelect: (tabRef: string) => void;
  readonly onCloseTabs: (tabRefs: readonly string[]) => void;
  readonly onNewTab: () => void;
  readonly onTabContextMenu?: (tabRef: string, at: ContextMenuPosition) => void;
}): React.JSX.Element {
  const [query, setQuery] = useState("");
  const showFilter = tabs.length > FILTER_THRESHOLD;
  const trimmed = query.trim().toLowerCase();
  const visible = useMemo(() => {
    if (!showFilter || trimmed === "") return tabs;
    return tabs.filter((tab) => {
      const title = (tab.title || "").toLowerCase();
      const host = siteHost(tab.url).toLowerCase();
      const url = tab.url.toLowerCase();
      return title.includes(trimmed) || host.includes(trimmed) || url.includes(trimmed);
    });
  }, [tabs, showFilter, trimmed]);
  const closableRefs = tabs
    .filter((tab) => tabStatus(tab, engagedTabRefs?.has(tab.tab_ref) === true).kind !== "working")
    .map((tab) => tab.tab_ref);

  const closeMenu = () => {
    setQuery("");
    onClose();
  };

  return (
    <AnchoredPopover
      open={open}
      onClose={closeMenu}
      anchor={anchor}
      align="end"
      variant="menu"
      ariaLabel="Open pages"
      menuSize="wide"
    >
      {showFilter && (
        <div className="p-1 pb-1.5">
          <SearchInput
            size="compact"
            value={query}
            onChange={setQuery}
            placeholder="Filter…"
            ariaLabel="Filter open pages"
            fill
            onClose={closeMenu}
          />
        </div>
      )}
      <MenuList
        foot={
          <>
            <Button
              variant="ghost"
              size="xs"
              leadingIcon={Plus}
              onClick={() => {
                onNewTab();
                closeMenu();
              }}
            >
              New tab
            </Button>
            <Button
              variant="ghost"
              size="xs"
              disabled={closableRefs.length === 0}
              onClick={() => {
                onCloseTabs(closableRefs);
                closeMenu();
              }}
            >
              Close all
            </Button>
          </>
        }
      >
        {visible.length === 0 ? (
          <EmptyLine>No matching pages</EmptyLine>
        ) : (
          visible.map((tab) => {
            const engaged = engagedTabRefs?.has(tab.tab_ref) === true;
            const status = tabStatus(tab, engaged);
            const working = status.kind === "working";
            const sleeping = status.kind === "sleeping";
            const selected = tab.tab_ref === selectedTabRef;
            const detail = tabDetail(tab, status);
            const blank = !tab.url || tab.url === "about:blank";
            return (
              <MenuRowWithClose
                key={tab.tab_ref}
                closeLabel={`Close ${tab.title || "page"}`}
                selected={selected}
                className={clsx("h-auto py-1.5", sleeping && "opacity-45")}
                onClose={() => onCloseTabs([tab.tab_ref])}
                onContextMenu={
                  onTabContextMenu === undefined
                    ? undefined
                    : (event) => {
                        event.preventDefault();
                        onTabContextMenu(tab.tab_ref, menuAtPointer(event, event.currentTarget));
                      }
                }
                onClick={() => {
                  onSelect(tab.tab_ref);
                  closeMenu();
                }}
              >
                <BrowserTabMark tab={tab} engaged={engaged} />
                <span className="flex min-w-0 flex-1 flex-col leading-tight">
                  <MenuItemTitle>
                    <span className={clsx(working && "dp-running-text", blank && "text-muted")}>
                      {tab.title || "New tab"}
                    </span>
                  </MenuItemTitle>
                  {!blank && <MenuItemDetail>{detail}</MenuItemDetail>}
                </span>
              </MenuRowWithClose>
            );
          })
        )}
      </MenuList>
    </AnchoredPopover>
  );
}
