import { Schema } from "effect";
import { create } from "zustand";
import type { JsonValue } from "@arden-hq/protocol";
import type { ApprovalState } from "@/stores/activity-types";
import { readStored, removeStored, writeStored } from "@/lib/data/storage";

export type CallArguments = Readonly<Record<string, JsonValue>>;
type Request = Pick<ApprovalState, "runId" | "toolId" | "askedAt">;

export function approvalKey(request: Request): string {
  return JSON.stringify([request.runId, request.toolId, request.askedAt]);
}

const draftKey = (request: Request) => `arden.approval.edit.${approvalKey(request)}`;
const edits = new Map<string, CallArguments>();
const isEdit = Schema.is(Schema.Record(Schema.String, Schema.Json));

export function getApprovalEditsDraft(request: Request): CallArguments | undefined {
  const key = draftKey(request);
  const current = edits.get(key);
  if (current !== undefined || request.runId === null || request.askedAt === null) return current;
  const saved = readStored(key, (value) => (isEdit(value) ? value : undefined));
  if (saved !== undefined) edits.set(key, saved);
  return saved;
}

export function setApprovalEditsDraft(request: Request, patch: CallArguments | undefined): void {
  const key = draftKey(request);
  if (patch === undefined) {
    edits.delete(key);
    removeStored(key);
    return;
  }
  edits.set(key, patch);
  if (request.runId !== null && request.askedAt !== null && !writeStored(key, patch)) {
    setSubmission(request, {
      kind: "error",
      message: "Arden couldn’t keep these edits after restart. Copy them before closing."
    });
  }
}

type Submission = { readonly kind: "busy" } | { readonly kind: "error"; readonly message: string };

export const useApprovalSubmissions = create<ReadonlyMap<string, Submission>>(() => new Map());

export function setSubmission(request: Request, value: Submission | undefined): void {
  useApprovalSubmissions.setState((previous) => {
    const next = new Map(previous);
    const key = approvalKey(request);
    if (value === undefined) next.delete(key);
    else next.set(key, value);
    return next;
  }, true);
}
