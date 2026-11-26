import { SettingsRows } from "@/components/layout/SettingsRows";
import { Text } from "@/components/layout/Text";
import { useState, type ReactNode } from "react";
import type { LocalModelsStatus } from "@arden-hq/protocol/local-models";
import type {
  DecisionSiteId,
  DecisionSiteStatus,
  DecisionSource,
  DecisionStatus,
  ModelEndpoint
} from "@arden-hq/protocol/model-endpoints";
import { installLocalModelApi, removeLocalModelApi, stopLocalModelApi } from "@/api/localModels";
import { setDecisionSourceApi } from "@/api/modelEndpoints";
import { Button } from "@/components/ui/Button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { createTabs } from "@/components/ui/Tabs";
import { Section } from "@/components/layout/Layout";
import { SettingsSettingRow } from "@/features/settings/components/SettingsPage";
import { EndpointFormBlock } from "@/features/settings/components/models/EndpointFormBlock";
import { LicenseLink } from "@/components/domain/LicenseLink";
import { ModelRow, ModelStatus } from "@/features/settings/components/models/ModelParts";
import { SettingsDataRow } from "@/features/settings/components/SettingsPage";
import { downloadParts, hostOf } from "@/features/settings/components/models/modelWords";
import {
  keyRefused,
  openForm,
  type EndpointForm,
  ENDPOINT_CHECK_KIND
} from "@/features/settings/lib/endpointForm";
import { downloadOf, freeBytesOf, MODEL_DOWNLOAD_KIND } from "@/features/settings/lib/localModels";
import { formatBytes } from "@arden-hq/std/count";
import { LOCAL_MODEL_INFO_KIND } from "@/lib/protocolValues/local-models";
import {
  DECISION_BACKEND_STATE,
  DECISION_SITE_STATUS_STATE,
  MODEL_ENDPOINT_HEALTH_STATE,
  MODEL_ENDPOINT_INPUT,
  MODEL_SOURCE
} from "@/lib/protocolValues/model-endpoints";

const { Tabs, Tab } = createTabs<DecisionSource>();

const PLACES: Record<DecisionSiteId, string> = {
  capture: "Where a handed screenshot belongs",
  automation_prefilter: "If an event should start an automation"
};

const DECIDES: Record<DecisionSiteStatus["state"], string> = {
  decision_model: "Decision model",
  helper: "Helper"
};

type Run<T> = (change: () => Promise<T>) => void;

export function DecisionModelSections({
  decision,
  local,
  endpoint,
  runDecision,
  runLocal,
  onEndpointSaved
}: {
  decision: DecisionStatus;
  local: LocalModelsStatus | undefined;
  endpoint: ModelEndpoint | null;
  runDecision: Run<DecisionStatus>;
  runLocal: Run<LocalModelsStatus>;
  onEndpointSaved: (endpoint: ModelEndpoint) => void;
}): React.JSX.Element {
  const [opened, setForm] = useState<EndpointForm | undefined>(undefined);
  const form = opened ?? (endpoint === null ? openForm("decision", null) : undefined);
  const { source, backend } = decision;
  const model = local?.models.find(
    (candidate) => candidate.kind === LOCAL_MODEL_INFO_KIND.decision
  );
  const broken = source === MODEL_SOURCE.endpoint && keyRefused(endpoint);
  const working =
    backend.state === DECISION_BACKEND_STATE.ready ||
    backend.state === DECISION_BACKEND_STATE.failing;
  const readsImages = working && backend.input === MODEL_ENDPOINT_INPUT.textImage;
  const epWorks =
    endpoint?.health.state === MODEL_ENDPOINT_HEALTH_STATE.works &&
    (form === undefined || form.check.kind === ENDPOINT_CHECK_KIND.works);
  const readsImagesLine =
    endpoint?.input === MODEL_ENDPOINT_INPUT.textImage ? "page text and screenshots" : "page text";

  const localRow = (): ReactNode => {
    if (model === undefined) return null;
    const download = downloadOf(model.install, freeBytesOf(local));
    const parts = downloadParts({
      download,
      bytes: model.totalBytes,
      plain:
        model.input === MODEL_ENDPOINT_INPUT.textImage ? "Reads text and images." : "Reads text.",
      onDownload: () => runLocal(() => installLocalModelApi(model.id)),
      onStop: () => runLocal(() => stopLocalModelApi(model.id))
    });
    const sub =
      download.kind === MODEL_DOWNLOAD_KIND.none ||
      download.kind === MODEL_DOWNLOAD_KIND.installed ? (
        <>
          {parts.sub} <LicenseLink name={model.license} url={model.licenseUrl} />
        </>
      ) : (
        parts.sub
      );
    if (download.kind !== MODEL_DOWNLOAD_KIND.installed)
      return <ModelRow title={model.name} {...parts} sub={sub} />;
    return (
      <ModelRow
        title={model.name}
        sub={sub}
        end={
          <ConfirmAction
            label={`Remove ${model.name}`}
            description={`This frees ${formatBytes(model.totalBytes, { base: 1000 })}. Arden then decides the way it does today.`}
            confirmLabel="Remove model"
            onConfirm={() => runLocal(() => removeLocalModelApi(model.id))}
          />
        }
      />
    );
  };

  const endpointSub = (): ReactNode => {
    if (broken)
      return (
        <Text as="span" size="label" tone="bad">
          The service refused the key. Arden retries on the next decision.
        </Text>
      );
    if (endpoint?.health.state === MODEL_ENDPOINT_HEALTH_STATE.failing)
      return "The service could not be reached. Arden retries on the next decision.";
    if (epWorks && endpoint)
      return `Arden sends ${readsImagesLine} to ${hostOf(endpoint.baseUrl)} when it decides.`;
    return "Jev, OpenRouter, or another decision service.";
  };
  const endpointStatus = (): ReactNode => {
    if (broken) return <ModelStatus word="Key refused" tone="bad" />;
    if (endpoint?.health.state === MODEL_ENDPOINT_HEALTH_STATE.failing)
      return <ModelStatus word="Unreachable" tone="bad" />;
    return undefined;
  };

  return (
    <>
      <Section label="Decision model">
        <SettingsRows>
          <SettingsSettingRow
            title="Decision model source"
            control={
              <Tabs
                variant="segmented"
                size="sm"
                value={source}
                onChange={(next) => runDecision(() => setDecisionSourceApi(next))}
                label="Decision model source"
              >
                <Tab value="local">On this Mac</Tab>
                <Tab value="endpoint">Your endpoint</Tab>
                <Tab value="off">Off</Tab>
              </Tabs>
            }
          />
          {source === MODEL_SOURCE.local && localRow()}
          {source === MODEL_SOURCE.endpoint && (
            <>
              <ModelRow
                title="Your endpoint"
                sub={endpointSub()}
                status={endpointStatus()}
                end={
                  form !== undefined ? undefined : (
                    <Button
                      size="sm"
                      variant={broken ? "secondary" : "ghost"}
                      onClick={() => setForm(openForm("decision", endpoint))}
                    >
                      {broken ? "Fix" : "Edit"}
                    </Button>
                  )
                }
              />
              {form !== undefined && (
                <EndpointFormBlock
                  kind="decision"
                  form={form}
                  saved={endpoint}
                  onChange={setForm}
                  onSaved={onEndpointSaved}
                />
              )}
            </>
          )}
        </SettingsRows>
      </Section>
      <Section label="Where it decides">
        <SettingsRows>
          {decision.sites.map((site) => (
            <PlaceRow
              key={site.site}
              site={site}
              working={working}
              readsImages={readsImages}
              retrying={backend.state === DECISION_BACKEND_STATE.failing}
            />
          ))}
        </SettingsRows>
      </Section>
    </>
  );
}

function PlaceRow({
  site,
  working,
  readsImages,
  retrying
}: {
  site: DecisionSiteStatus;
  working: boolean;
  readsImages: boolean;
  retrying: boolean;
}) {
  const needsImages = working && site.needsImages && !readsImages;
  const retries = retrying && site.state === DECISION_SITE_STATUS_STATE.decisionModel;
  return (
    <SettingsDataRow
      columns="place"
      title={PLACES[site.site]}
      sub={needsImages ? "Needs a model that reads images." : undefined}
      cell={<ModelStatus word={retries ? "Decision model (retry)" : DECIDES[site.state]} />}
    />
  );
}
