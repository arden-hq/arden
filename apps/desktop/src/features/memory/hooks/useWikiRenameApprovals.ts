import { refreshWhenStale } from "@/lib/dom/focusRefresh";
import { useCallback, useEffect, useRef, useState } from "react";
import { invalidateMemoryArtifactCache } from "@/api/memoryArtifacts";
import {
  acceptWikiRenameApproval,
  listWikiRenameApprovals,
  rejectWikiRenameApproval,
  requestWikiRenameApproval,
  type WikiRenameApproval
} from "@/api/wiki";
import { useMutationState } from "@/hooks/useMutationState";
import { userErrorText } from "@/lib/format/userErrorText";

export interface WikiRenameDraft {
  pageId: string;
  oldPath: string;
  oldTitle: string;
  expectedVersion: string;
  expectedHead: string;
}

const isInFlight = (approval: WikiRenameApproval): boolean =>
  approval.status === "pending" || approval.status === "applying";

const decideApproval = (approvalId: string, decision: "accept" | "reject") =>
  decision === "accept"
    ? acceptWikiRenameApproval(approvalId)
    : rejectWikiRenameApproval(approvalId);

export function useWikiRenameApprovals(onResolved: (approval: WikiRenameApproval) => void) {
  const [draft, setDraft] = useState<WikiRenameDraft | null>(null);
  const [approvals, setApprovals] = useState<WikiRenameApproval[]>([]);
  const { busy: pending, error, run, fail: setError } = useMutationState();
  const [reconciliationRequired, setReconciliationRequired] = useState(false);
  const [verification, setVerification] = useState<"loading" | "ready" | "error">("loading");
  const mounted = useRef(true);
  const requestId = useRef(0);
  const reconciliationRequiredRef = useRef(false);
  const requestFailure = useRef<string | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      requestId.current += 1;
    };
  }, []);

  const refresh = useCallback(async () => {
    if (reconciliationRequiredRef.current) return;
    setVerification("loading");
    const currentRequest = ++requestId.current;
    const superseded = () => !mounted.current || requestId.current !== currentRequest;
    try {
      const next = await listWikiRenameApprovals();
      if (superseded()) return;
      setApprovals(next);
      if (next.length > 0) setDraft(null);
      setError(null);
      setVerification("ready");
    } catch (reason) {
      if (superseded()) return;
      requestFailure.current = null;
      reconciliationRequiredRef.current = true;
      setReconciliationRequired(true);
      setVerification("error");
      const detail = userErrorText(reason);
      setError(`Couldn’t check pending rename approvals: ${detail}`);
    }
  }, [setError]);

  const reconcileFailedRequest = useCallback(
    async (failure: string) => {
      requestFailure.current = failure;
      reconciliationRequiredRef.current = true;
      setReconciliationRequired(true);
      const currentRequest = ++requestId.current;
      const superseded = () => !mounted.current || requestId.current !== currentRequest;
      try {
        const next = await listWikiRenameApprovals();
        if (superseded()) return;
        setApprovals(next);
        if (next.length > 0) {
          setDraft(null);
          requestFailure.current = null;
          setError(null);
        } else {
          setError(failure);
        }
        reconciliationRequiredRef.current = false;
        setReconciliationRequired(false);
        setVerification("ready");
      } catch (reason) {
        if (superseded()) return;
        const detail = userErrorText(reason);
        setVerification("error");
        setError(
          `Rename request outcome is unknown. Could not check pending approvals: ${detail}. Retry the status check before continuing.`
        );
      }
    },
    [setError]
  );

  useEffect(() => {
    // oxlint-disable-next-line react-hooks-js/set-state-in-effect -- a reconciliation state machine (request ids, a reconciliation gate), not a plain fetch on mount; useCachedRead's keep-value and abort rules do not fit it (W5-24)
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const refreshOnFocus = refreshWhenStale(() => {
      void refresh();
    });
    window.addEventListener("focus", refreshOnFocus);
    return () => window.removeEventListener("focus", refreshOnFocus);
  }, [refresh]);

  const request = useCallback(
    async (input: {
      pageId: string;
      newPath: string;
      newTitle: string;
      expectedVersion: string;
      expectedHead: string;
    }) => {
      if (pending) return;
      const perform = async (): Promise<void> => {
        try {
          const result = await requestWikiRenameApproval(input);
          if (result.status === "accepted") invalidateMemoryArtifactCache();
          if (!mounted.current) return;
          requestId.current += 1;
          reconciliationRequiredRef.current = false;
          setReconciliationRequired(false);
          setVerification("ready");
          requestFailure.current = null;
          setDraft(null);
          if (isInFlight(result)) {
            setApprovals((current) => [
              result,
              ...current.filter((approval) => approval.approvalId !== result.approvalId)
            ]);
          } else {
            onResolved(result);
          }
          setError(null);
        } catch (reason) {
          if (mounted.current) {
            const detail = userErrorText(reason);
            await reconcileFailedRequest(`Rename request failed: ${detail}`);
          }
        }
      };
      await run(perform);
    },
    [onResolved, pending, reconcileFailedRequest, run, setError]
  );

  const reconcile = useCallback(async () => {
    if (pending || !reconciliationRequiredRef.current) return;
    const perform = async (): Promise<void> => {
      try {
        if (requestFailure.current != null) {
          await reconcileFailedRequest(requestFailure.current);
        } else {
          setVerification("loading");
          const next = await listWikiRenameApprovals();
          if (!mounted.current) return;
          setApprovals(next);
          if (next.length > 0) setDraft(null);
          reconciliationRequiredRef.current = false;
          setReconciliationRequired(false);
          setVerification("ready");
          setError(null);
        }
      } catch (reason) {
        if (!mounted.current) return;
        const detail = userErrorText(reason);
        setVerification("error");
        setError(`Couldn’t check pending rename approvals: ${detail}`);
      }
    };
    await run(perform);
  }, [pending, reconcileFailedRequest, run, setError]);

  const resolve = useCallback(
    async (approvalId: string, decision: "accept" | "reject") => {
      if (pending) return;
      const perform = async (): Promise<void> => {
        try {
          const result = await decideApproval(approvalId, decision);
          if (result.status === "accepted") invalidateMemoryArtifactCache();
          if (!mounted.current) return;
          requestId.current += 1;
          if (isInFlight(result)) {
            setApprovals((current) => [
              result,
              ...current.filter(
                (approval) =>
                  approval.approvalId !== approvalId && approval.approvalId !== result.approvalId
              )
            ]);
          } else {
            setApprovals((current) =>
              current.filter((approval) => approval.approvalId !== approvalId)
            );
            onResolved(result);
            void refresh();
          }
          setError(null);
        } catch (reason) {
          if (mounted.current) setError(userErrorText(reason));
        }
      };
      await run(perform);
    },
    [onResolved, pending, refresh, run, setError]
  );

  const activeApproval = approvals[0] ?? null;
  const openDraft = useCallback(
    (next: WikiRenameDraft) => {
      reconciliationRequiredRef.current = false;
      setReconciliationRequired(false);
      requestFailure.current = null;
      setError(null);
      setDraft(next);
    },
    [setError]
  );
  const cancelDraft = useCallback(() => {
    if (pending || reconciliationRequiredRef.current) return;
    setDraft(null);
    setError(null);
  }, [pending, setError]);
  return {
    draft,
    openDraft,
    cancelDraft,
    activeApproval,
    pending,
    error,
    reconciliationRequired,
    verification,
    request,
    reconcile,
    resolve
  };
}
