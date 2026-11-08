import { useEffect, useMemo, useState } from "react";
import { useStore } from "@/stores";
import { listAutomationsApi } from "@/api/automations";
import { fetchWorkPage } from "@/api/spaces";
import { listWikiPages } from "@/api/wiki";
import {
  entityHref,
  PLACE_REFERENCES,
  type EntityReference
} from "@/lib/navigation/entityReferences";

interface ReferenceSearch {
  readonly entries: EntityReference[];
  readonly loading: boolean;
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

const OPENING: ReferenceSearch = { entries: [], loading: true, error: undefined };
const CLOSED: ReferenceSearch = { entries: [], loading: false, error: undefined };

export function useEntityReferences(enabled: boolean): ReferenceSearch {
  const [state, setState] = useState<ReferenceSearch>(OPENING);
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
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    void Promise.allSettled([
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
          .filter((page) => page.resourceState === "active" && page.lifecycle === "active")
          .map((page): EntityReference => ({
            kind: "memory",
            label: page.title || page.path,
            href: entityHref("memory", page.path)
          }))
      ),
      taskReferences()
    ]).then((results) => {
      if (!current) return;
      setState({
        entries: results.flatMap((result) => (result.status === "fulfilled" ? result.value : [])),
        loading: false,
        error: results.some((result) => result.status === "rejected")
          ? "Some references could not be loaded. Type @ again to retry."
          : undefined
      });
    });
    return () => {
      current = false;
      setState(OPENING);
    };
  }, [enabled]);
  return enabled
    ? { ...state, entries: [...spaceEntries, ...state.entries, ...PLACE_REFERENCES] }
    : CLOSED;
}
