import { after, type Cancel } from "@/lib/dom/schedule";
import { useCallback, useRef, useState } from "react";
import { SAVED_HOLD_MS, useMutationState } from "@/hooks/useMutationState";
import { useTimeoutFlag } from "@/hooks/useTimeoutFlag";
import { userErrorText } from "@/lib/format/userErrorText";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { useLatest } from "@/lib/react/useLatest";
import { useOnMount } from "@/lib/react/useOnMount";

type AutosaveIssues<T> = Partial<Record<keyof T, string>>;
type AutosaveStatus =
  | { kind: "loading" }
  | { kind: "unavailable"; error: string }
  | { kind: "ready" };

export interface Autosave<T extends object> {
  status: AutosaveStatus;
  draft: T | null;
  stored: T | null;
  busy: boolean;
  confirmed: boolean;
  saveError: string | null;
  issues: AutosaveIssues<T>;
  edit: (patch: Partial<T>) => void;
  retry: () => void;
  reload: () => void;
}

const LOADING: AutosaveStatus = { kind: "loading" };
const keysOf = <T extends object>(v: Partial<T>): Array<keyof T> =>
  Object.keys(v) as Array<keyof T>;

export function useAutosave<T extends object>({
  load,
  save,
  validate,
  debounceMs = 500
}: {
  load: () => Promise<T>;
  save: (patch: Partial<T>, stored: T) => Promise<T>;
  validate?: (draft: T) => AutosaveIssues<T>;
  debounceMs?: number;
}): Autosave<T> {
  const [loadRequest, setLoadRequest] = useState(0);
  const [settled, setSettled] = useState<{ request: number; status: AutosaveStatus } | null>(null);
  const [draft, setDraft] = useState<T | null>(null);
  const [stored, setStored] = useState<T | null>(null);
  const { busy, error: saveError, run: runSave, reset: resetSaveError } = useMutationState();
  const [issues, setIssues] = useState<AutosaveIssues<T>>({});
  const [confirmed, fireConfirmed] = useTimeoutFlag(SAVED_HOLD_MS);
  const [hasEdits, setHasEdits] = useState(false);

  const draftRef = useRef<T | null>(null);
  const storedRef = useRef<T | null>(null);
  const editedRef = useRef(new Set<keyof T>());
  const timerRef = useRef<Cancel | undefined>(undefined);
  const busyRef = useRef(false);
  const disposedRef = useRef(false);
  const latest = useLatest({ save, validate });

  const flush = useCallback(() => {
    const send = (): void => {
      timerRef.current?.();
      timerRef.current = undefined;
      const cur = draftRef.current;
      const truth = storedRef.current;
      if (busyRef.current || cur === null || truth === null) return;
      const held: AutosaveIssues<T> = latest.current.validate?.(cur) ?? {};
      const patch: Partial<T> = {};
      for (const k of editedRef.current) {
        if (held[k] !== undefined) continue;
        if (Object.is(cur[k], truth[k])) editedRef.current.delete(k);
        else patch[k] = cur[k];
      }
      const sent = keysOf(patch);
      for (const k of sent) editedRef.current.delete(k);
      if (!disposedRef.current) setHasEdits(editedRef.current.size > 0);
      if (sent.length === 0) return;
      busyRef.current = true;
      void runSave(async () => {
        let next: T;
        try {
          next = await latest.current.save(patch, truth);
        } catch (cause) {
          busyRef.current = false;
          for (const k of sent) editedRef.current.add(k);
          if (!disposedRef.current) setHasEdits(true);
          throw cause;
        }
        storedRef.current = next;
        if (!disposedRef.current) setStored(next);
        const now = draftRef.current;
        if (now !== null) {
          const merged = { ...now };
          for (const k of sent) {
            if (!editedRef.current.has(k) && Object.is(now[k], patch[k])) merged[k] = next[k];
          }
          draftRef.current = merged;
          if (!disposedRef.current) setDraft(merged);
        }
        busyRef.current = false;
        if (!disposedRef.current && editedRef.current.size === 0) fireConfirmed();
        if (editedRef.current.size > 0 && timerRef.current === undefined) {
          if (disposedRef.current) send();
          else timerRef.current = after(debounceMs, send);
        }
      });
    };
    send();
  }, [debounceMs, fireConfirmed, latest, runSave]);

  const edit = useCallback(
    (patch: Partial<T>) => {
      const cur = draftRef.current;
      if (cur === null) return;
      const merged = { ...cur, ...patch };
      draftRef.current = merged;
      for (const k of keysOf(patch)) editedRef.current.add(k);
      setHasEdits(editedRef.current.size > 0);
      setDraft(merged);
      setIssues(latest.current.validate?.(merged) ?? {});
      timerRef.current?.();
      timerRef.current = after(debounceMs, flush);
    },
    [debounceMs, flush, latest]
  );

  const retry = useCallback(() => {
    resetSaveError();
    flush();
  }, [flush, resetSaveError]);
  const reload = useCallback(() => setLoadRequest((n) => n + 1), []);

  useAsyncWork(
    (signal) => {
      const request = loadRequest;
      return load().then(
        (next) => {
          if (signal.aborted) return;
          storedRef.current = next;
          draftRef.current = next;
          editedRef.current.clear();
          setHasEdits(false);
          setStored(next);
          setDraft(next);
          setIssues(latest.current.validate?.(next) ?? {});
          setSettled({ request, status: { kind: "ready" } });
        },
        (cause: unknown) => {
          if (!signal.aborted)
            setSettled({ request, status: { kind: "unavailable", error: userErrorText(cause) } });
        }
      );
    },
    [loadRequest]
  );

  const latestFlush = useLatest(flush);
  useOnMount(() => {
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
      latestFlush.current();
    };
  });

  return {
    status: settled?.request === loadRequest ? settled.status : LOADING,
    draft,
    stored,
    busy,
    confirmed: confirmed && !busy && !hasEdits,
    saveError,
    issues,
    edit,
    retry,
    reload
  };
}
