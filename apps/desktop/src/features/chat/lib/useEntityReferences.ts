import { useMemo, useState } from "react";
import { useStore } from "@/stores";
import { listAutomationsApi } from "@/api/automations";
import { fetchWorkPage } from "@/api/spaces";
import { listWikiPages } from "@/api/wiki";
import {
  entityHref,
  PLACE_REFERENCES,
  type EntityReference
} from "@/lib/navigation/entityReferences";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { WIKI_PAGE_LIFECYCLE, WIKI_RESOURCE_STATE } from "@/lib/protocolValues/wiki";
import { PROMISE_SETTLED_STATUS } from "@/lib/desktop/bridgeValues";

interface ReferenceSearch {
  readonly entries: EntityReference[];
  readonly error: string | undefined;
}

async function taskReferences(): Promise<EntityReference[]> {
  const entries: EntityReference[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await fetchWorkPage({ limit: 100, ...(cursor ? { cursor } : {}) });
    for (const item of page.items)
      entries.push({ kind: "task", label: item.text, href: entityHref("task", item.item_id) });
    cursor = page.next_cursor ?? undefined;
    if (cursor && cursors.has(cursor)) throw new Error("Task pagination did not advance");
    if (cursor) cursors.add(cursor);
  } while (cursor);
  return entries;
}

function loadEntityReferences(): Promise<ReferenceSearch> {
  return Promise.allSettled([
    listAutomationsApi().then((items) =>
      items.flatMap((item): EntityReference[] =>
        item.automation_ref
          ? [
              {
                kind: "automation",
                label: item.name,
                href: entityHref("automation", item.automation_ref)
              }
            ]
          : []
      )
    ),
    listWikiPages().then(({ pages }) =>
      pages
        .filter(
          (page) =>
            page.resourceState === WIKI_RESOURCE_STATE.active &&
            page.lifecycle === WIKI_PAGE_LIFECYCLE.active
        )
        .map((page): EntityReference => ({
          kind: "memory",
          label: page.title || page.path,
          href: entityHref("memory", page.path)
        }))
    ),
    taskReferences()
  ]).then((results) => ({
    entries: results.flatMap((result) =>
      result.status === PROMISE_SETTLED_STATUS.fulfilled ? result.value : []
    ),
    error: results.some((result) => result.status === PROMISE_SETTLED_STATUS.rejected)
      ? "Some references could not be loaded. Type @ again to retry."
      : undefined
  }));
}

const EMPTY: ReferenceSearch = { entries: [], error: undefined };

export function useEntityReferences(enabled: boolean): ReferenceSearch {
  const [state, setState] = useState<ReferenceSearch>(EMPTY);
  const spaces = useStore((store) => store.spaces.overview?.spaces);
  const spaceEntries = useMemo(
    (): EntityReference[] =>
      (spaces ?? []).map((space) => ({
        kind: "space",
        label: space.title,
        href: entityHref("space", space.key)
      })),
    [spaces]
  );
  useAsyncWork(
    (signal) => {
      if (!enabled) return;
      signal.addEventListener("abort", () => setState(EMPTY));
      return loadEntityReferences().then((found) => {
        if (!signal.aborted) setState(found);
      });
    },
    [enabled]
  );
  return enabled
    ? { ...state, entries: [...spaceEntries, ...state.entries, ...PLACE_REFERENCES] }
    : EMPTY;
}
