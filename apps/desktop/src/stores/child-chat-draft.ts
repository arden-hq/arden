import { isApprovalMode } from "@arden-hq/protocol/permissions";
import type { ChildChatDraftState } from "@/stores/types";
import { readStored, removeStored, writeStored } from "@/lib/data/storage";
import { isRecord } from "@arden-hq/std/json";

const STORAGE_KEY = "arden.desktop.childChatDraft.v1";

export function loadChildChatDraft(
  options: { readonly storage?: Pick<Storage, "getItem"> } = {}
): ChildChatDraftState | null {
  return readStored(STORAGE_KEY, decodeChildChatDraft, options.storage) ?? null;
}

function decodeChildChatDraft(value: unknown): ChildChatDraftState | undefined {
  {
    if (!isRecord(value)) return undefined;
    const sourceSessionId = value["sourceSessionId"];
    const requestId = value["requestId"];
    if (typeof sourceSessionId !== "string" || typeof requestId !== "string") return undefined;
    const base = {
      sourceSessionId,
      requestId,
      ...(typeof value["sessionId"] === "string" ? { sessionId: value["sessionId"] } : {})
    };
    if (value["phase"] === "closing") return { ...base, phase: "closing" };
    if (value["phase"] === "open" && typeof value["sessionId"] === "string") {
      return { ...base, phase: "open", sessionId: value["sessionId"] };
    }
    if (value["phase"] === "editing" && typeof value["text"] === "string") {
      return { ...base, phase: "editing", text: value["text"] };
    }
    if (
      (value["phase"] === "sending" || value["phase"] === "retry") &&
      typeof value["text"] === "string" &&
      typeof value["clientId"] === "string" &&
      typeof value["submittedText"] === "string" &&
      isApprovalMode(value["approvalMode"])
    ) {
      return {
        ...base,
        phase: "retry",
        text: value["text"],
        clientId: value["clientId"],
        submittedText: value["submittedText"],
        approvalMode: value["approvalMode"]
      };
    }
    return undefined;
  }
}

export function tryPersistChildChatDraft(
  draft: ChildChatDraftState | null,
  options: { readonly storage?: Pick<Storage, "removeItem" | "setItem"> } = {}
): boolean {
  return draft === null
    ? removeStored(STORAGE_KEY, options.storage)
    : writeStored(STORAGE_KEY, draft, options.storage);
}
