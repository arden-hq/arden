import { useSyncExternalStore } from "react";
import { listMemoryArtifactSummaries } from "@/api/memoryArtifacts";
import { resolveMemoryPath } from "@/api/memoryPath";
import { moduleState } from "@/lib/data/moduleState";
import { useMirror } from "@/lib/react/useMirror";
import { getState, useStore } from "@/stores";

interface MemoryPageIdentity {
  readonly pageId: string | undefined;
  readonly path: string;
  readonly title: string;
  readonly aliases: readonly string[];
}

interface IndexState {
  pages: readonly MemoryPageIdentity[] | undefined;
  vaultVersion: number;
  reading: boolean;
  listeners: Set<() => void>;
}

const state = moduleState<IndexState>(() => ({
  pages: undefined,
  vaultVersion: -1,
  reading: false,
  listeners: new Set()
}));

function refresh(vaultVersion: number): void {
  const current = state();
  if (current.reading || current.vaultVersion === vaultVersion) return;
  current.reading = true;
  let succeeded = false;
  listMemoryArtifactSummaries()
    .then(({ artifacts }) => {
      succeeded = true;
      current.pages = artifacts.map(({ pageId, path, title, aliases }) => ({
        pageId,
        path,
        title,
        aliases
      }));
      current.vaultVersion = vaultVersion;
      for (const listener of current.listeners) listener();
    })
    .catch(() => {})
    .finally(() => {
      current.reading = false;
      if (succeeded) {
        const latest = getState().memoryVaultVersion;
        if (latest !== vaultVersion) refresh(latest);
      }
    });
}

function subscribe(listener: () => void): () => void {
  const { listeners } = state();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const snapshot = (): readonly MemoryPageIdentity[] | undefined => state().pages;

export function useMemoryLinkIndex(): readonly MemoryPageIdentity[] | undefined {
  const vaultVersion = useStore((s) => s.memoryVaultVersion);
  useMirror(vaultVersion, refresh);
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
