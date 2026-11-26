import { SEPARATOR, type MenuEntry } from "@/lib/menu/model";
import { viewState } from "@/stores/view";
import { filesBridge, linksBridge, shellBridge } from "@/lib/desktop/bridge";
import { LocalFilePermissionError } from "@/lib/desktop/systemPermissions";
import { getState } from "@/stores";
import { localFileView } from "@/lib/navigation/localFileView";
import { copy } from "@/lib/menu/fileMenuItems";
import { fileName } from "@/lib/navigation/fileLocation";
import { LINK_OPEN_BEHAVIOR } from "@/stores/pref-types";
import {
  LOCAL_FILE_READ_ERROR,
  LOCAL_FILE_READ_KIND,
  type LocalFileRead
} from "@/lib/desktop/localFileRead";

export const LOCAL_FILE_FAILURE_REASON = {
  ...LOCAL_FILE_READ_ERROR,
  openFailed: "open_failed"
} as const;
export type LocalFileFailureReason =
  (typeof LOCAL_FILE_FAILURE_REASON)[keyof typeof LOCAL_FILE_FAILURE_REASON];

export type LocalFileFailure = { reason: LocalFileFailureReason; message: string };

const isHtmlPage = (path: string): boolean => /\.html?$/i.test(path);

const isViewable = (path: string): boolean =>
  /\.(?:html?|pdf|png|jpe?g|gif|webp|avif|bmp|svg)$/i.test(path);

export async function openLocalPath(
  path: string,
  { signal }: { signal?: AbortSignal | undefined } = {}
): Promise<LocalFileFailure | null> {
  return openLocal(path, isViewable(path) ? "page" : "source", signal);
}

const AS = { page: "page", source: "source" } as const;
type As = (typeof AS)[keyof typeof AS];

async function openLocal(
  path: string,
  as: As,
  signal?: AbortSignal
): Promise<LocalFileFailure | null> {
  signal?.throwIfAborted();
  const result: LocalFileRead = await filesBridge().readText(path);
  signal?.throwIfAborted();
  if (
    as === AS.page &&
    (result.kind === LOCAL_FILE_READ_KIND.text ||
      (result.kind === LOCAL_FILE_READ_KIND.error &&
        (result.reason === LOCAL_FILE_READ_ERROR.tooLarge ||
          result.reason === LOCAL_FILE_READ_ERROR.binary)))
  ) {
    return openPage(path);
  }
  if (result.kind === LOCAL_FILE_READ_KIND.text) {
    viewState().setViewingMarkdown(localFileView(path, result.content));
    return null;
  }
  if (
    result.kind === LOCAL_FILE_READ_KIND.directory ||
    result.reason === LOCAL_FILE_READ_ERROR.binary ||
    result.reason === LOCAL_FILE_READ_ERROR.tooLarge
  ) {
    const message = await shellBridge().openPath(path);
    return message ? { reason: LOCAL_FILE_FAILURE_REASON.openFailed, message } : null;
  }
  if (result.reason === LOCAL_FILE_READ_ERROR.permission)
    throw new LocalFilePermissionError(result.message);
  return { reason: result.reason, message: result.message };
}

async function openPage(path: string): Promise<LocalFileFailure | null> {
  try {
    if ((await linksBridge().openLocalPage(path)) === LINK_OPEN_BEHAVIOR.arden)
      getState().showBrowserPane();
    return null;
  } catch {
    return openLocalPathWithDefaultApp(path);
  }
}

async function openLocalPathWithDefaultApp(path: string): Promise<LocalFileFailure | null> {
  const message = await shellBridge().openPath(path);
  return message ? { reason: LOCAL_FILE_FAILURE_REASON.openFailed, message } : null;
}

export function revealLocalPath(path: string): Promise<boolean> {
  return shellBridge().showItemInFolder(path);
}

export function fileItems(
  path: string,
  open: () => void = () => void openLocalPath(path)
): MenuEntry[] {
  return [
    { id: "open", label: "Open", run: open },
    ...(isHtmlPage(path)
      ? [{ id: "view-source", label: "View source", run: () => void openLocal(path, "source") }]
      : []),
    {
      id: "open-with-default-app",
      label: "Open with default app",
      run: () => void openLocalPathWithDefaultApp(path)
    },
    { id: "reveal", label: "Show in Finder", run: () => void revealLocalPath(path) },
    SEPARATOR,
    { id: "copy-path", label: "Copy path", run: () => copy(path) },
    { id: "copy-name", label: "Copy name", run: () => copy(fileName(path)) }
  ];
}
