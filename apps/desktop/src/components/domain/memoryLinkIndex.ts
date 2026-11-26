import { useSyncExternalStore } from "react";
import { readSharedMemoryIndex } from "@/api/memoryArtifacts";
import { resolveMemoryPath } from "@/api/memoryPath";
import { moduleState } from "@/lib/data/moduleState";
import { useOnMount } from "@/lib/react/useOnMount";

interface MemoryPageIdentity {
  readonly pageId: string | undefined;
  readonly path: string;
  readonly title: string;
  readonly aliases: readonly string[];
}

const FRESH_MS = 60_000;

interface IndexState {
  pages: readonly MemoryPageIdentity[] | undefined;
  readAt: number;
  reading: boolean;
  listeners: Set<() => void>;
}

const state = moduleState<IndexState>(() => ({
  pages: undefined,
  readAt: 0,
  reading: false,
  listeners: new Set()
}));

function refresh(): void {
  const current = state();
  if (current.reading || Date.now() - current.readAt < FRESH_MS) return;
  current.reading = true;
  readSharedMemoryIndex()
    .then(({ artifacts }) => {
      current.pages = artifacts.map(({ pageId, path, title, aliases }) => ({
        pageId,
        path,
        title,
        aliases
      }));
      current.readAt = Date.now();
      for (const listener of current.listeners) listener();
    })
    .catch(() => {})
    .finally(() => {
      current.reading = false;
    });
}

function subscribe(listener: () => void): () => void {
  const { listeners } = state();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const snapshot = (): readonly MemoryPageIdentity[] | undefined => state().pages;

export function useMemoryLinkIndex(): readonly MemoryPageIdentity[] | undefined {
  useOnMount(refresh);
  return useSyncExternalStore(subscribe, snapshot);
}

export function isMemoryPage(
  pages: readonly MemoryPageIdentity[] | undefined,
  path: string
): boolean {
  return pages !== undefined && resolveMemoryPath(pages, path) !== undefined;
}

export function memoryPageByRef(
  pages: readonly MemoryPageIdentity[] | undefined,
  pageRef: string
): { readonly path: string; readonly name: string } | undefined {
  const page = pages?.find((candidate) => candidate.pageId === pageRef);
  if (page === undefined) return undefined;
  const fileName = (page.path.split("/").at(-1) ?? page.path).replace(/\.md$/i, "");
  return { path: page.path, name: page.title.trim() || fileName };
}
