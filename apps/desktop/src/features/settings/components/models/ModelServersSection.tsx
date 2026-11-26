import { useState, type ReactNode } from "react";
import { Text } from "@/components/layout/Text";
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
  type ServerHealth,
  SERVER_HEALTH
} from "@/features/settings/lib/modelServers";
import { useModelEndpoints } from "@/hooks/useModelReads";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { DIALOG_MODE } from "@/features/settings/lib/dialogMode";

type DialogTarget =
  | { readonly kind: "add" }
  | { readonly kind: "edit"; readonly server: ChatModelEndpoint };

export function ModelServersSection(): React.JSX.Element {
  const endpoints = useModelEndpoints();
  const [dialog, setDialog] = useState<{ target: DialogTarget; open: boolean; key: number }>();
  const servers = endpoints.state.kind === LOAD_PHASE.ready ? endpoints.state.value.chat : [];
  const open = (target: DialogTarget) =>
    setDialog({ target, open: true, key: (dialog?.key ?? 0) + 1 });
  const closeIfStillShown = (key: number) =>
    setDialog((shown) => (shown?.key === key ? { ...shown, open: false } : shown));
  const reread = () => void endpoints.apply(getModelEndpointsApi).catch(endpoints.retry);

  if (endpoints.state.kind === LOAD_PHASE.failed)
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
            endpoints.state.kind === LOAD_PHASE.loading ? (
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
          saved={dialog.target.kind === DIALOG_MODE.edit ? dialog.target.server : undefined}
          onClose={() => closeIfStillShown(dialog.key)}
          onSaved={() => closeIfStillShown(dialog.key)}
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
        health === SERVER_HEALTH.keyRefused ? (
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
    case SERVER_HEALTH.works:
      return serverDetail(server);
    case SERVER_HEALTH.unreachable:
      return "The server could not be reached. Its models fail until it answers.";
    case SERVER_HEALTH.keyRefused:
      return (
        <Text as="span" size="label" tone="bad">
          The service refused the key. Its models fail until you fix it.
        </Text>
      );
  }
}
