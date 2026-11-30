import { UNTRACKED_FILE_KIND } from "@arden-hq/revisions/effect"
import type { UntrackedFile, WorkingTreeStatusOptions } from "@arden-hq/revisions/effect"

const isPagePath = (path: string): boolean => path.endsWith(".md")

export const UNTRACKED_PAGES: WorkingTreeStatusOptions = { readUntracked: isPagePath }

export interface UntrackedFiles {
  readonly notInMemory: ReadonlyArray<string>
  readonly otherFiles: ReadonlyArray<string>
  readonly unreadableFiles: ReadonlyArray<{ readonly path: string; readonly reason: string }>
}

export const untrackedFiles = (files: ReadonlyArray<UntrackedFile>): UntrackedFiles => {
  const readable = files
    .filter((file) => file.kind !== UNTRACKED_FILE_KIND.unreadable)
    .map((file) => file.path)
  return {
    notInMemory: readable.filter(isPagePath),
    otherFiles: readable.filter((path) => !isPagePath(path)),
    unreadableFiles: files.flatMap((file) =>
      file.kind === UNTRACKED_FILE_KIND.unreadable ? [{ path: file.path, reason: file.reason }] : []
    )
  }
}
