import { useCallback, type Dispatch, type RefObject, type SetStateAction } from "react";
import type {
  MemoryArtifactDetail,
  MemoryArtifactSummary
} from "@/features/memory/lib/notebookTypes";

export function useMemoryArtifactUpdates({
  setArtifacts,
  setTabs,
  setDiffClosing,
  mutationPendingRef,
  clearSelection
}: {
  setArtifacts: Dispatch<SetStateAction<MemoryArtifactSummary[]>>;
  setTabs: Dispatch<SetStateAction<string[]>>;
  setDiffClosing: Dispatch<SetStateAction<boolean>>;
  mutationPendingRef: RefObject<boolean>;
  clearSelection: (path?: string) => void;
}): {
  updateArtifactRevision: (path: string, revision: string) => void;
  removeMissingArtifact: (path: string) => void;
  replaceRestoredArtifact: (detail: MemoryArtifactDetail) => void;
  closeDiffAfterRestore: () => void;
  handleArchived: (path: string) => void;
} {
  const updateArtifactRevision = useCallback(
    (path: string, revision: string) => {
      setArtifacts((current) =>
        current.map((artifact) => (artifact.path === path ? { ...artifact, revision } : artifact))
      );
    },
    [setArtifacts]
  );

  const removeMissingArtifact = useCallback(
    (path: string) => {
      setArtifacts((current) => current.filter((artifact) => artifact.path !== path));
      if (!mutationPendingRef.current) clearSelection(path);
    },
    [clearSelection, mutationPendingRef, setArtifacts]
  );

  const replaceRestoredArtifact = useCallback(
    (detail: MemoryArtifactDetail) => {
      setArtifacts((current) =>
        current.map((artifact) => {
          if (artifact.path !== detail.path) return artifact;
          const {
            content: _content,
            editableContent: _editableContent,
            frontmatter: _frontmatter,
            ...summary
          } = detail;
          return summary;
        })
      );
    },
    [setArtifacts]
  );

  const closeDiffAfterRestore = useCallback(() => setDiffClosing(true), [setDiffClosing]);
  const handleArchived = useCallback(
    (path: string) => {
      setTabs((current) => current.filter((tabPath) => tabPath !== path));
      clearSelection(path);
    },
    [clearSelection, setTabs]
  );

  return {
    updateArtifactRevision,
    removeMissingArtifact,
    replaceRestoredArtifact,
    closeDiffAfterRestore,
    handleArchived
  };
}
