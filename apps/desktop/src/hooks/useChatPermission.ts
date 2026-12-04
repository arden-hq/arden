import { sessionApprovalMode } from "@arden-hq/protocol/permissions";
import { useCallback, useMemo, useRef, useState } from "react";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import type { SessionPermission } from "@arden-hq/protocol/permissions";
import { DEFAULT_APPROVAL_MODE } from "@arden-hq/protocol/permissions";
import type { ChatApprovalMode } from "@arden-hq/protocol/chat";
import { approvalModeOf } from "@/domain/approval/approvalModes";
import {
  getSessionPermission,
  onPermissionsChanged,
  setSessionPermission
} from "@/api/permissions";
import { useStore } from "@/stores";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { useSubscription } from "@/lib/react/useSubscription";

type PermissionState =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ready"; permission: SessionPermission }
  | { kind: "saving"; permission: SessionPermission };

interface HeldPermission {
  readonly request: string;
  readonly state: PermissionState;
}

const LOADING: PermissionState = { kind: "loading" };

export function useChatPermission(sessionId: string | null): {
  mode: ChatApprovalMode;
  lock: string | undefined;
  setMode: (next: ChatApprovalMode) => void;
} {
  const connected = useStore((state) => state.connected);
  const [permissionRevision, setPermissionRevision] = useState(0);
  useSubscription(
    () => onPermissionsChanged(() => setPermissionRevision((revision) => revision + 1)),
    []
  );
  const request = `${sessionId}\u0000${connected}\u0000${permissionRevision}`;
  const [held, setHeld] = useState<HeldPermission | null>(null);
  const state = held?.request === request ? held.state : LOADING;
  const generation = useRef(0);
  useAsyncWork(
    (signal) => {
      const current = ++generation.current;
      if (sessionId === null) return;
      const settled = () => !signal.aborted && generation.current === current;
      return getSessionPermission(sessionId).then(
        (permission) => {
          if (settled()) setHeld({ request, state: { kind: "ready", permission } });
        },
        () => {
          if (settled()) setHeld({ request, state: { kind: "error" } });
        }
      );
    },
    [sessionId, connected, permissionRevision, request]
  );

  const permission = "permission" in state ? state.permission : undefined;
  const savedMode =
    permission?.kind === "chat" || permission?.kind === "inherited"
      ? (sessionApprovalMode(permission) ?? DEFAULT_APPROVAL_MODE)
      : DEFAULT_APPROVAL_MODE;
  const mode = savedMode;
  const lock = permissionLock(sessionId, state);
  const setMode = useCallback(
    (next: ChatApprovalMode) => {
      if (lock !== undefined || next === mode) return;
      if (sessionId === null || permission?.kind !== "chat") return;
      const current = ++generation.current;
      setHeld({ request, state: { kind: "saving", permission } });
      void setSessionPermission(sessionId, next).then(
        (saved) => {
          if (generation.current !== current) return;
          setHeld({ request, state: { kind: "ready", permission: saved } });
        },
        (error: unknown) => {
          if (generation.current !== current) return;
          setHeld({ request, state: { kind: "ready", permission } });
          useStore
            .getState()
            .setError(
              `Couldn’t save permission settings. ${reportActionFailure("change chat approval mode", error, { context: { sessionId, next } })}`
            );
        }
      );
    },
    [lock, mode, permission, request, sessionId]
  );
  return useMemo(
    () => ({
      mode,
      lock,
      setMode
    }),
    [mode, lock, setMode]
  );
}

function permissionLock(sessionId: string | null, state: PermissionState): string | undefined {
  if (sessionId === null) return "No chat is open.";
  if (state.kind === "loading") return "Permissions are not ready yet.";
  if (state.kind === "error") return "Permissions unavailable. Reopen this Chat to retry.";
  if (state.kind === "saving") return "Saving permissions…";
  if (state.permission.kind === "chat") return undefined;
  if (state.permission.kind === "inherited") {
    const mode = sessionApprovalMode(state.permission);
    return `${mode === null ? "Ask if unsure" : approvalModeOf(mode).label}. Managed by the parent Chat.`;
  }
  const permission = state.permission;
  const labels: Record<string, string> = {
    none: "No tools",
    read_only: "Read only",
    reports: "Read + save reports",
    browser: "Browser on this Mac",
    all: "All tools",
    space: "Space tasks",
    memory_capture: "Memory capture",
    agent_research: "Research agent",
    agent_code: "Code agent"
  };
  const label = labels[permission.tool_scope] ?? permission.tool_scope;
  if (permission.tool_scope === "space") {
    const approval = sessionApprovalMode(permission);
    const mode = approval === null ? "" : `, ${approvalModeOf(approval).label}`;
    return `${label}${mode}. Change it in Settings, Permissions.`;
  }
  return `${label}. Managed in automation settings.`;
}
