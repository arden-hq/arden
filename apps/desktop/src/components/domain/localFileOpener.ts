import { fileName } from "@/lib/navigation/fileLocation";
import { useCallback, useState } from "react";
import { LocalFilePermissionError } from "@/lib/desktop/systemPermissions";
import {
  LOCAL_FILE_FAILURE_REASON,
  openLocalPath,
  type LocalFileFailure,
  type LocalFileFailureReason
} from "@/actions/localFiles";
import { showNotice } from "@/lib/toast/toast";

const FAILURE: Partial<
  Record<LocalFileFailureReason, { word: string; says: (name: string) => string }>
> = {
  missing: { word: "missing", says: (name) => `${name} is no longer on disk.` },
  invalid: { word: "unreadable", says: (name) => `${name} could not be read.` },
  [LOCAL_FILE_FAILURE_REASON.openFailed]: {
    word: "wouldn\u2019t open",
    says: (name) => `${name} has no app that opens it.`
  }
};

function announce(label: string, path: string, failure: LocalFileFailure): void {
  const name = fileName(path);
  const reason = FAILURE[failure.reason];
  showNotice(
    {
      title: label,
      detail: reason ? reason.says(name) : `${name} could not be opened.`,
      status: { word: reason?.word ?? "unavailable", tone: "danger" },
      action: { label: "Copy path", copy: path }
    },
    `local-file:${path}`
  );
}

export type UseLocalFileOpenerResult = {
  failure: LocalFileFailure | undefined;
  recovering: boolean;
  retry: (signal?: AbortSignal) => Promise<void>;
  open: () => void;
  dismiss: () => void;
};

export function useLocalFileOpener(path: string, label: string): UseLocalFileOpenerResult {
  const [failure, setFailure] = useState<LocalFileFailure>();
  const [recovering, setRecovering] = useState(false);
  const retry = useCallback(
    async (signal?: AbortSignal) => {
      const error = await openLocalPath(path, { signal });
      if (error) throw new Error(error.message);
      setRecovering(false);
    },
    [path]
  );
  const open = () => {
    if (failure) return announce(label, path, failure);
    void openLocalPath(path)
      .then((error) => {
        if (error) {
          setFailure(error);
          announce(label, path, error);
        }
      })
      .catch((error: unknown) => {
        if (error instanceof LocalFilePermissionError) return setRecovering(true);
        const opaque: LocalFileFailure = {
          reason: LOCAL_FILE_FAILURE_REASON.invalid,
          message: "File could not be opened"
        };
        setFailure(opaque);
        announce(label, path, opaque);
      });
  };
  return { failure, recovering, retry, open, dismiss: () => setRecovering(false) };
}
