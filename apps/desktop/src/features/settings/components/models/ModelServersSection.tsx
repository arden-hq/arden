import { useState, type ReactNode } from "react";
import type { ChatModelEndpoint } from "@arden-hq/protocol/model-endpoints";
import { getModelEndpointsApi } from "@/api/modelEndpoints";
import { Section } from "@/components/layout/Layout";
import { SettingsRows } from "@/components/layout/SettingsRows";
import { Button } from "@/components/ui/Button";
import { SettingsError, SettingsSkeleton } from "@/features/settings/components/SettingsPage";
import { ModelRow, ModelStatus } from "@/features/settings/components/models/ModelParts";
import { ModelServerDialog } from "@/features/settings/components/models/ModelServerDialog";
import { settingsErrorMessage } from "@/features/settings/lib/settingsLoadState";
import {
  serverDetail,
  serverHealth,
  type ServerHealth
} from "@/features/settings/lib/modelServers";
import { useModelEndpoints } from "@/hooks/useModelReads";

/** Which server the dialog shows: a new one, or the saved one as it was when the dialog opened. */
type DialogTarget =
  | { readonly kind: "add" }
  | { readonly kind: "edit"; readonly server: ChatModelEndpoint };

/**
 * Settings → Models → Model servers: one row per saved chat model server, then "Add a server".
 * Health is not pushed, so the list is read again after every change, as the search and
 * decision endpoints are; the model list itself follows the engine's provider_changed.
 */
export function ModelServersSection(): React.JSX.Element {
  const endpoints = useModelEndpoints();
  const [dialog, setDialog] = useState<{ target: DialogTarget; open: boolean; key: number }>();
  const servers = endpoints.state.kind === "ready" ? endpoints.state.value.chat : [];
  const open = (target: DialogTarget) =>
    setDialog({ target, open: true, key: (dialog?.key ?? 0) + 1 });
  // Closes the dialog that asked, never one opened since.
  const close = (key: number) =>
    setDialog((shown) => (shown?.key === key ? { ...shown, open: false } : shown));
  const reread = () => void endpoints.apply(getModelEndpointsApi).catch(endpoints.retry);

  if (endpoints.state.kind === "failed")
    return (
      <Section label="Model servers">
        <SettingsError
          title="Couldn’t load your model servers"
          message={settingsErrorMessage(endpoints.state.message)}
          onRetry={endpoints.retry}
        />
      </Section>
    );

  return (
    <Section label="Model servers">
      <SettingsRows>
        {servers.map((server) => (
          <ServerRow
            key={server.id}
            server={server}
            onEdit={() => open({ kind: "edit", server })}
          />
        ))}
        <ModelRow
          title="Add a server"
          sub="llama.cpp, OpenRouter, or another chat model server."
          end={
            endpoints.state.kind === "loading" ? (
              <SettingsSkeleton width={48} />
            ) : (
              <Button size="sm" onClick={() => open({ kind: "add" })}>
                Add
              </Button>
            )
          }
        />
      </SettingsRows>
      {dialog !== undefined && (
        <ModelServerDialog
          key={dialog.key}
          open={dialog.open}
          saved={dialog.target.kind === "edit" ? dialog.target.server : undefined}
          onClose={() => close(dialog.key)}
          onSaved={() => close(dialog.key)}
          onChanged={reread}
          onRemoved={(next) => void endpoints.apply(() => Promise.resolve(next))}
        />
      )}
    </Section>
  );
}

function ServerRow({ server, onEdit }: { server: ChatModelEndpoint; onEdit: () => void }) {
  const health = serverHealth(server);
  return (
    <ModelRow
      title={server.group}
      sub={rowDetail(server, health)}
      status={<ModelStatus {...STATUS[health]} />}
      end={
        health === "key_refused" ? (
          <Button size="sm" onClick={onEdit}>
            Fix
          </Button>
        ) : (
          <Button size="sm" variant="ghost" onClick={onEdit}>
            Edit
          </Button>
        )
      }
    />
  );
}

const STATUS: Record<ServerHealth, { readonly word: string; readonly tone?: "bad" }> = {
  works: { word: "In use" },
  unreachable: { word: "Unreachable", tone: "bad" },
  key_refused: { word: "Key refused", tone: "bad" }
};

function rowDetail(server: ChatModelEndpoint, health: ServerHealth): ReactNode {
  switch (health) {
    case "works":
      return serverDetail(server);
    case "unreachable":
      return "The server could not be reached. Its models fail until it answers.";
    case "key_refused":
      return (
        <span className="model-bad">
          The service refused the key. Its models fail until you fix it.
        </span>
      );
  }
}
