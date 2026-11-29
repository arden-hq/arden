import { useMemo, type ReactNode } from "react";
import { navigateToMemory } from "@/actions/navigation";
import { WikiLinkContext, type WikiLinkHandlers } from "@/lib/markdown/wikilink";
import { isMemoryPage, useMemoryLinkIndex } from "@/components/domain/memoryLinkIndex";

export function WikiLinks({ children }: { children: ReactNode }): React.JSX.Element {
  const pages = useMemoryLinkIndex();
  const handlers = useMemo<WikiLinkHandlers>(
    () => ({
      exists: () => false,
      existsInline: (target) => isMemoryPage(pages, target),
      onNavigate: (target) => void navigateToMemory(target),
      onNavigateInline: (target, anchor) => void navigateToMemory(target, anchor ?? undefined)
    }),
    [pages]
  );
  return <WikiLinkContext.Provider value={handlers}>{children}</WikiLinkContext.Provider>;
}
