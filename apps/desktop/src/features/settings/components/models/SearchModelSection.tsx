import { SettingsRows } from "@/components/layout/SettingsRows";
import { Text } from "@/components/layout/Text";
import { Meter } from "@/components/ui/Meter";
import { Fragment, useState, type ReactNode } from "react";
import type { EmbeddingIndexStatus } from "@arden-hq/protocol/embeddings";
import type { LocalModelInfo, LocalModelsStatus } from "@arden-hq/protocol/local-models";
import { SEARCH_ENDPOINT_MODEL_ID, type ModelEndpoint } from "@arden-hq/protocol/model-endpoints";
import { controlEmbeddingIndexApi, setEmbeddingModelApi } from "@/api/embeddings";
import { installLocalModelApi, removeLocalModelApi, stopLocalModelApi } from "@/api/localModels";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Button } from "@/components/ui/Button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { createTabs } from "@/components/ui/Tabs";
import { Section } from "@/components/layout/Layout";
import { SettingsSettingRow } from "@/features/settings/components/SettingsPage";
import { EndpointFormBlock } from "@/features/settings/components/models/EndpointFormBlock";
import { ModelRow, ModelStatus } from "@/features/settings/components/models/ModelParts";
import {
  downloadParts,
  hostOf,
  openStorage
} from "@/features/settings/components/models/modelWords";
import {
  keyRefused,
  openForm,
  type EndpointForm,
  ENDPOINT_CHECK_KIND
} from "@/features/settings/lib/endpointForm";
import {
  downloadOf,
  freeBytesOf,
  searchRowOf,
  type SearchRowAction,
  type SearchRowStatus,
  SEARCH_ROW_ACTION,
  MODEL_DOWNLOAD_KIND,
  SEARCH_ROW_STATUS
} from "@/features/settings/lib/localModels";
import {
  indexEstimate,
  searchSourceOf,
  searchView,
  type SearchSource,
  type SearchReindex,
  type SearchView,
  SEARCH_REINDEX_KIND
} from "@/features/settings/lib/searchModel";
import { formatBytes, groupedCount } from "@arden-hq/std/count";
import { LOCAL_MODEL_INFO_KIND } from "@/lib/protocolValues/local-models";
import { MODEL_SOURCE } from "@/lib/protocolValues/model-endpoints";

const SEARCH_MODELS: Record<string, { readonly name: string; readonly sub: string }> = {
  "granite-embedding-97m-multilingual-r2-q8": {
    name: "Granite 97M",
    sub: "Small and fast. Many languages."
  }
};

const { Tabs, Tab } = createTabs<SearchSource>();

const minutesLeft = (etaSeconds: number): string => {
  const left = Math.max(1, Math.round(etaSeconds / 60));
  return left === 1 ? "About 1 min left." : `About ${left} min left.`;
};

type Run<T> = (change: () => Promise<T>) => void;

export function SearchModelSection({
  status,
  local,
  endpoint,
  runIndex,
  runLocal,
  onEndpointSaved
}: {
  status: EmbeddingIndexStatus;
  local: LocalModelsStatus | undefined;
  endpoint: ModelEndpoint | null | undefined;
  runIndex: Run<EmbeddingIndexStatus>;
  runLocal: Run<LocalModelsStatus>;
  onEndpointSaved: (endpoint: ModelEndpoint) => void;
}): React.JSX.Element {
  const [form, setForm] = useState<EndpointForm | undefined>(undefined);
  const view = searchView(status);
  const { active, reindex, keptOff } = view;
  const [picked, setPicked] = useState<{ from: SearchSource; to: SearchSource } | undefined>(
    undefined
  );
  const current = searchSourceOf(view);
  const source = picked?.from === current ? picked.to : current;
  const freeBytes = freeBytesOf(local) ?? undefined;
  const catalogName = (modelId: string) =>
    local?.models.find((model) => model.id === modelId)?.name;
  const nameOf = (modelId: string): string =>
    modelId === SEARCH_ENDPOINT_MODEL_ID
      ? (endpoint?.model ?? "your endpoint")
      : (SEARCH_MODELS[modelId]?.name ?? catalogName(modelId) ?? modelId);
  const broken = active === SEARCH_ENDPOINT_MODEL_ID && keyRefused(endpoint ?? null);
  const activeName = active === undefined ? "" : nameOf(active);
  const verb = view.indexed === undefined ? "Indexing" : "Re-indexing";
  const bytesOf = (modelId: string) => view.indexBytes.get(modelId) ?? 0;
  const tightBy = (modelId: string) => tightFor(view, modelId, freeBytes);

  let sourceHint: string | null = null;
  if (source === MODEL_SOURCE.off)
    sourceHint = keptOff
      ? `${nameOf(keptOff)} index kept, ${formatBytes(bytesOf(keptOff), { base: 1000 })}.`
      : null;

  const use = (modelId: string) => {
    if (modelId === SEARCH_ENDPOINT_MODEL_ID) setForm(undefined);
    runIndex(() => setEmbeddingModelApi({ kind: "model", modelId }));
  };
  const stop = () =>
    runIndex(() =>
      view.indexed === undefined
        ? setEmbeddingModelApi({ kind: "off", keepIndex: false })
        : controlEmbeddingIndexApi("cancel")
    );

  const choiceButton = (modelId: string) => {
    const instant = view.indexed === modelId;
    const pages = view.totalPages === undefined ? "all" : `all ${groupedCount(view.totalPages)}`;
    const where =
      modelId === SEARCH_ENDPOINT_MODEL_ID && endpoint
        ? `Arden sends ${pages} Wiki pages to ${hostOf(endpoint.baseUrl)} to read them again. Later pages and searches go there too.`
        : `Arden reads ${pages} Wiki pages again.`;
    return (
      <ConfirmAction
        label={`Use ${nameOf(modelId)}`}
        description={instant ? "Arden kept its index, so search uses it again at once." : where}
        confirmLabel={instant ? "Use model" : "Re-index Wiki"}
        tone="neutral"
        triggerVariant="secondary"
        disabled={reindex !== undefined}
        onConfirm={() => use(modelId)}
      >
        Use
      </ConfirmAction>
    );
  };
  const choiceOrSpace = (modelId: string): ReactNode =>
    tightBy(modelId) === undefined ? (
      choiceButton(modelId)
    ) : (
      <Button size="sm" variant="ghost" onClick={openStorage}>
        Open Storage
      </Button>
    );
  const statusOf = (modelId: string): ReactNode =>
    rowStatus(endpointStatusOf(view, modelId, tightBy(modelId) !== undefined));
  const tightSub = (modelId: string) => {
    const needs = tightBy(modelId);
    return needs === undefined
      ? undefined
      : `Needs ${formatBytes(needs, { base: 1000 })} more while both indexes exist.`;
  };

  const downloadRow = (model: LocalModelInfo) => {
    const plain = SEARCH_MODELS[model.id]?.sub ?? "";
    const download = downloadOf(model.install, freeBytesOf(local));
    const onDownload = () => runLocal(() => installLocalModelApi(model.id));
    const parts = downloadParts({
      download,
      bytes: model.totalBytes,
      plain,
      onDownload,
      onStop: () => runLocal(() => stopLocalModelApi(model.id))
    });
    const row = searchRowOf({
      download,
      inUse: active === model.id,
      reindex: reindex?.to === model.id ? reindex.kind : undefined,
      kept: view.keptOff === model.id,
      tight: tightBy(model.id) !== undefined
    });
    const indexNote =
      view.indexed === model.id
        ? ` This also deletes its index (${formatBytes(bytesOf(model.id), { base: 1000 })}).`
        : "";
    const button = (action: SearchRowAction): ReactNode => {
      switch (action) {
        case SEARCH_ROW_ACTION.download:
          return (
            <Button size="sm" onClick={onDownload}>
              Download
            </Button>
          );
        case SEARCH_ROW_ACTION.stop:
          return (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => runLocal(() => stopLocalModelApi(model.id))}
            >
              Stop download
            </Button>
          );
        case SEARCH_ROW_ACTION.resume:
        case SEARCH_ROW_ACTION.retry:
          return (
            <Button size="sm" onClick={onDownload}>
              {action === SEARCH_ROW_ACTION.resume ? "Resume" : "Retry"}
            </Button>
          );
        case SEARCH_ROW_ACTION.storage:
          return (
            <Button size="sm" variant="ghost" onClick={openStorage}>
              Open Storage
            </Button>
          );
        case SEARCH_ROW_ACTION.use:
          return choiceButton(model.id);
        case SEARCH_ROW_ACTION.remove:
          return (
            <ConfirmAction
              label={`Remove ${model.name}`}
              description={`This frees ${formatBytes(model.totalBytes, { base: 1000 })}.${indexNote} You can download it again.`}
              confirmLabel="Remove model"
              onConfirm={() => runLocal(() => removeLocalModelApi(model.id))}
            />
          );
      }
    };
    const installed = download.kind === MODEL_DOWNLOAD_KIND.installed;
    return (
      <ModelRow
        key={model.id}
        title={model.name}
        sub={(installed ? tightSub(model.id) : undefined) ?? parts.sub}
        status={installed ? rowStatus(row.status) : parts.status}
        end={
          row.actions.length === 0 ? undefined : (
            <>
              {row.actions.map((action) => (
                <Fragment key={action}>{button(action)}</Fragment>
              ))}
            </>
          )
        }
      />
    );
  };

  const epWorks = form?.check.kind === ENDPOINT_CHECK_KIND.works;
  const endpointSub = (): ReactNode => {
    if (broken)
      return (
        <Text as="span" size="label" tone="bad">
          The service stopped accepting the key. Until you fix it, search finds pages by their
          words.
        </Text>
      );
    const needs = tightSub(SEARCH_ENDPOINT_MODEL_ID);
    if (needs !== undefined && endpoint) return needs;
    if (endpoint && (form === undefined || epWorks))
      return `${endpoint.model} on ${hostOf(endpoint.baseUrl)}.`;
    return "OpenRouter, or a service with OpenAI embeddings.";
  };
  const endpointStatus = (): ReactNode => {
    if (broken) return <ModelStatus word="Key refused" tone="bad" />;
    return endpoint ? statusOf(SEARCH_ENDPOINT_MODEL_ID) : undefined;
  };
  const endpointEnd = (): ReactNode => {
    if (!endpoint && form === undefined)
      return (
        <Button size="sm" onClick={() => setForm(openForm("search", null))}>
          Set up
        </Button>
      );
    if (!endpoint) return undefined;
    if (broken && form === undefined)
      return (
        <Button size="sm" onClick={() => setForm(openForm("search", endpoint))}>
          Fix
        </Button>
      );
    const inUse = active === SEARCH_ENDPOINT_MODEL_ID || reindex?.to === SEARCH_ENDPOINT_MODEL_ID;
    if (form !== undefined)
      return epWorks && !inUse ? choiceOrSpace(SEARCH_ENDPOINT_MODEL_ID) : undefined;
    if (inUse)
      return (
        <Button size="sm" variant="ghost" onClick={() => setForm(openForm("search", endpoint))}>
          Edit
        </Button>
      );
    return choiceOrSpace(SEARCH_ENDPOINT_MODEL_ID);
  };

  return (
    <Section label="Search model">
      <SettingsRows>
        {reindex && (
          <SettingsSettingRow
            title={
              <BlurSwap swapKey={reindex.kind}>{reindexTitle(reindex, verb, nameOf)}</BlurSwap>
            }
            control={
              <>
                {reindex.kind === SEARCH_REINDEX_KIND.run && (
                  <Button
                    size="sm"
                    onClick={() => runIndex(() => controlEmbeddingIndexApi("pause"))}
                  >
                    Pause
                  </Button>
                )}
                {reindex.kind !== SEARCH_REINDEX_KIND.run && (
                  <Button
                    size="sm"
                    onClick={() => runIndex(() => controlEmbeddingIndexApi("resume"))}
                  >
                    {reindex.kind === SEARCH_REINDEX_KIND.pause ? "Resume" : "Retry"}
                  </Button>
                )}
                <ConfirmAction
                  label={`Stop ${verb.toLowerCase()}`}
                  description={`Arden drops the ${groupedCount(reindex.done)} pages it read.`}
                  confirmLabel={`Stop ${verb.toLowerCase()}`}
                  tone="neutral"
                  onConfirm={stop}
                >
                  Cancel
                </ConfirmAction>
              </>
            }
            progress={
              <Meter
                value={reindex.loading ? 0 : reindex.done}
                max={reindex.total}
                tone={reindex.kind === SEARCH_REINDEX_KIND.run ? "accent" : "neutral"}
                label="Re-index"
              />
            }
            detail={
              <>
                {reindex.kind === SEARCH_REINDEX_KIND.fail && (
                  <Text as="span" size="label" tone="bad">
                    The search model stopped working.{" "}
                  </Text>
                )}
                {reindex.loading ? (
                  `Loading ${nameOf(reindex.to)}…`
                ) : (
                  <>
                    {`${groupedCount(reindex.done)} of ${groupedCount(reindex.total)} pages.`}{" "}
                    {reindex.kind === SEARCH_REINDEX_KIND.run && reindex.etaSeconds !== undefined
                      ? minutesLeft(reindex.etaSeconds)
                      : null}
                  </>
                )}
              </>
            }
          />
        )}
        <SettingsSettingRow
          title="Source"
          detail={sourceHint}
          control={
            <Tabs
              variant="segmented"
              size="sm"
              value={source}
              onChange={(next) => setPicked({ from: current, to: next })}
              label="Search model source"
            >
              <Tab value="local">On this Mac</Tab>
              <Tab value="endpoint">Your endpoint</Tab>
              <Tab value="off">Off</Tab>
            </Tabs>
          }
        />
        {source === MODEL_SOURCE.local &&
          (local?.models ?? [])
            .filter((model) => model.kind === LOCAL_MODEL_INFO_KIND.embedding)
            .map((model) => downloadRow(model))}
        {source === MODEL_SOURCE.endpoint && endpoint !== undefined && (
          <ModelRow
            title="Your endpoint"
            sub={endpointSub()}
            status={endpointStatus()}
            end={endpointEnd()}
          />
        )}
        {source === MODEL_SOURCE.endpoint && endpoint !== undefined && form !== undefined && (
          <EndpointFormBlock
            kind="search"
            form={form}
            saved={endpoint}
            onChange={setForm}
            onSaved={onEndpointSaved}
          />
        )}
        {source === MODEL_SOURCE.off && active !== undefined && (
          <ModelRow
            title="Off"
            sub={null}
            end={
              <ConfirmAction
                label="Turn off the search model"
                triggerVariant="secondary"
                tone="neutral"
                description={`If you keep the index for ${activeName}, it can come back at once.`}
                disabled={reindex !== undefined}
                choices={[
                  {
                    label: `Delete ${formatBytes(bytesOf(active), { base: 1000 })}`,
                    tone: "danger",
                    onSelect: () =>
                      runIndex(() => setEmbeddingModelApi({ kind: "off", keepIndex: false }))
                  },
                  {
                    label: "Keep index",
                    primary: true,
                    onSelect: () =>
                      runIndex(() => setEmbeddingModelApi({ kind: "off", keepIndex: true }))
                  }
                ]}
              >
                Turn off
              </ConfirmAction>
            }
          />
        )}
      </SettingsRows>
    </Section>
  );
}

function tightFor(view: SearchView, modelId: string, freeBytes: number | undefined) {
  if (freeBytes === undefined || view.indexed === modelId) return undefined;
  const needs = indexEstimate(view, modelId);
  return needs !== undefined && needs > freeBytes ? needs : undefined;
}

function endpointStatusOf(
  view: SearchView,
  modelId: string,
  tight: boolean
): SearchRowStatus | undefined {
  if (tight) return SEARCH_ROW_STATUS.notEnoughSpace;
  if (view.active === modelId) return SEARCH_ROW_STATUS.inUse;
  if (view.reindex?.to === modelId && view.reindex.kind === SEARCH_REINDEX_KIND.run)
    return SEARCH_ROW_STATUS.indexing;
  if (view.keptOff === modelId) return SEARCH_ROW_STATUS.indexKept;
  return undefined;
}

function rowStatus(status: SearchRowStatus | undefined): ReactNode {
  switch (status) {
    case undefined:
      return undefined;
    case SEARCH_ROW_STATUS.inUse:
      return <ModelStatus word="In use" />;
    case SEARCH_ROW_STATUS.indexing:
      return <ModelStatus word="Indexing" />;
    case SEARCH_ROW_STATUS.indexKept:
      return <ModelStatus word="Index kept" />;
    case SEARCH_ROW_STATUS.notEnoughSpace:
      return <ModelStatus word="Not enough space" tone="warn" />;
    case SEARCH_ROW_STATUS.downloading:
    case SEARCH_ROW_STATUS.stopped:
    case SEARCH_ROW_STATUS.downloadFailed:
      return undefined;
  }
}

function reindexTitle(
  reindex: SearchReindex,
  verb: string,
  nameOf: (modelId: string) => string
): string {
  switch (reindex.kind) {
    case SEARCH_REINDEX_KIND.run:
      return `${verb} Wiki for ${nameOf(reindex.to)}`;
    case SEARCH_REINDEX_KIND.pause:
      return `${verb} paused`;
    case SEARCH_REINDEX_KIND.fail:
      return `${verb} stopped`;
  }
}
