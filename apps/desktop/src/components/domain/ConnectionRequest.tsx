import type { ReactNode } from "react";
import { useMutationState } from "@/hooks/useMutationState";
import { Button } from "@/components/ui/Button";
import { CardActions, CardFoot } from "@/components/ui/CardParts";
import { useStore, type PendingConnection } from "@/stores";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { InlineError } from "@/components/ui/InlineError";

export function ConnectionRequest({
  connection,
  mutable = true,
  onResolve,
  children
}: {
  connection: PendingConnection;
  mutable?: boolean;
  onResolve: (approved: boolean) => Promise<void>;
  children?: ReactNode;
}): React.JSX.Element {
  const openPanel = useStore((state) => state.openPanel);
  const { busy, isBusy, error, runAs } = useMutationState<"check" | "skip">();
  const resolve = async (approved: boolean) => {
    if (busy || !mutable) return;
    await runAs(
      approved ? "check" : "skip",
      () => onResolve(approved),
      (cause) => {
        const reason = reportActionFailure("answer connection request", cause, {
          context: { approved }
        });
        return approved
          ? `Couldn’t check the connection. ${reason}`
          : `Couldn’t save your choice. ${reason}`;
      }
    );
  };
  return (
    <div className="connection-request" aria-busy={busy}>
      {children}
      <p className="m-0 text-sm leading-5 text-muted">{connection.capability}</p>
      {connection.accountRef && (
        <p className="m-0 break-words text-xs text-muted">Account: {connection.accountRef}</p>
      )}
      {connection.detail && connection.detail !== connection.capability && (
        <p className="m-0 text-xs text-muted">{connection.detail}</p>
      )}
      {connection.requiredScopes.length > 0 && (
        <p className="m-0 break-words text-xs text-muted">
          Permissions:{" "}
          {connection.requiredScopes.map((scope) => scope.split("/").at(-1)).join(", ")}
        </p>
      )}
      {error && <InlineError>{error}</InlineError>}
      <CardActions label="Connection actions">
        <CardFoot>
          <Button
            size="sm"
            disabled={busy || !mutable}
            onClick={() => openPanel({ panel: "settings", tab: "integrations" })}
          >
            Open Settings
          </Button>
          <Button size="sm" disabled={busy || !mutable} onClick={() => void resolve(true)}>
            {isBusy("check") ? "Checking…" : "Check connection"}
          </Button>
          <Button
            size="sm"
            variant="quiet"
            disabled={busy || !mutable}
            onClick={() => void resolve(false)}
          >
            {isBusy("skip") ? "Saving…" : "Skip"}
          </Button>
        </CardFoot>
      </CardActions>
    </div>
  );
}
