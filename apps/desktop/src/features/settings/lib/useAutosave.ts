import type { ValueTable } from "@/lib/valueTable";
import { after, type Cancel } from "@/lib/dom/schedule";
import { useCallback, useRef, useState } from "react";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { useOnMount } from "@/lib/react/useOnMount";
import { SAVED_HOLD_MS, useMutationState } from "@/hooks/useMutationState";
import { useTimeoutFlag } from "@/hooks/useTimeoutFlag";
import { useLatest } from "@/lib/react/useLatest";
import { userErrorText } from "@/lib/format/userErrorText";

const AUTOSAVE_DEBOUNCE_MS = 500;

type AutosaveIssues<T> = Partial<Record<keyof T, string>>;

interface AutosaveOptions<T extends object> {
  load: () => Promise<T>;
  save: (patch: Partial<T>, stored: T) => Promise<T>;
  validate?: (draft: T) => AutosaveIssues<T>;
  debounceMs?: number;
}

type AutosaveStatus =
  | { kind: "loading" }
  | { kind: "unavailable"; error: string }
  | { kind: "ready" };

export const AUTOSAVE_STATUS_KIND: ValueTable<AutosaveStatus["kind"]> = {
  unavailable: "unavailable",
  ready: "ready",
  loading: "loading"
};

const LOADING: AutosaveStatus = { kind: "loading" };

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

const keysOf = <T extends object>(value: Partial<T>): Array<keyof T> =>
  Object.keys(value) as Array<keyof T>;

export function useAutosave<T extends object>({
  load,
  save,
  validate,
  debounceMs = AUTOSAVE_DEBOUNCE_MS
}: AutosaveOptions<T>): Autosave<T> {
  const [loadRequest, setLoadRequest] = useState(0);
  const [settled, setSettled] = useState<{
    readonly request: number;
    readonly status: AutosaveStatus;
  } | null>(null);
  const status = settled?.request === loadRequest ? settled.status : LOADING;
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

  const pendingPatch = useCallback((): Partial<T> => {
    const current = draftRef.current;
    const truth = storedRef.current;
    if (current === null || truth === null) return {};
    const held: AutosaveIssues<T> = latest.current.validate?.(current) ?? {};
    const patch: Partial<T> = {};
    for (const key of editedRef.current) {
      if (held[key] !== undefined) continue;
      if (Object.is(current[key], truth[key])) {
        editedRef.current.delete(key);
        continue;
      }
      patch[key] = current[key];
    }
    return patch;
  }, [latest]);

  const flush = useCallback(() => {
    const send = (): void => {
      timerRef.current?.();
      timerRef.current = undefined;
      if (busyRef.current || storedRef.current === null) return;
      const patch = pendingPatch();
      const sent = keysOf(patch);
      for (const key of sent) editedRef.current.delete(key);
      if (!disposedRef.current) setHasEdits(editedRef.current.size > 0);
      if (sent.length === 0) return;
      busyRef.current = true;
      const truth = storedRef.current;
      void runSave(async () => {
        let next: T;
        try {
          next = await latest.current.save(patch, truth);
        } catch (cause) {
          busyRef.current = false;
          for (const key of sent) editedRef.current.add(key);
          if (!disposedRef.current) setHasEdits(true);
          throw cause;
        }
        storedRef.current = next;
        if (!disposedRef.current) setStored(next);
        const current = draftRef.current;
        if (current !== null) {
          const merged = { ...current };
          for (const key of sent) {
            if (!editedRef.current.has(key) && Object.is(current[key], patch[key]))
              merged[key] = next[key];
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
  }, [debounceMs, fireConfirmed, latest, runSave, pendingPatch]);

  const edit = useCallback(
    (patch: Partial<T>) => {
      const current = draftRef.current;
      if (current === null) return;
      const merged = { ...current, ...patch };
      draftRef.current = merged;
      for (const key of keysOf(patch)) editedRef.current.add(key);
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
          if (signal.aborted) return;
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
    status,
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
