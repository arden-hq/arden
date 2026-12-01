import { isApiStatus } from "@/api/core";
import { restoreArchivedWikiPage } from "@/api/wiki";
import { getState } from "@/stores";
import { archivedWikiPagesRemote } from "@/stores/server-lists";

export async function fetchArchivedWikiPages(): Promise<void> {
  if (!getState().connected) return;
  await archivedWikiPagesRemote.read();
}

async function restoreOneWikiPage(pageId: string): Promise<void> {
  const current = archivedWikiPagesRemote.get()?.find((page) => page.pageId === pageId);
  if (current === undefined) {
    throw new Error("Refresh your archive before restoring this Memory page.");
  }
  try {
    await restoreArchivedWikiPage({
      pageId: current.pageId,
      expectedVersion: current.version,
      expectedHead: current.repositoryHead
    });
  } catch (cause) {
    if (!isApiStatus(cause, 409)) throw cause;
    await archivedWikiPagesRemote.read();
    const latest = archivedWikiPagesRemote.get()?.find((page) => page.pageId === pageId);
    if (latest === undefined || latest.version !== current.version) throw cause;
    await restoreArchivedWikiPage({
      pageId: latest.pageId,
      expectedVersion: latest.version,
      expectedHead: latest.repositoryHead
    });
  }
  await archivedWikiPagesRemote.read();
}

export async function restoreArchivedMemoryPage(pageId: string): Promise<void> {
  await restoreOneWikiPage(pageId);
}

export async function restoreArchivedMemoryBulk(pageIds: ReadonlyArray<string>): Promise<void> {
  let firstError: unknown = null;
  for (const pageId of pageIds) {
    try {
      await restoreOneWikiPage(pageId);
    } catch (cause) {
      firstError ??= cause;
    }
  }
  if (firstError !== null) throw firstError;
}
