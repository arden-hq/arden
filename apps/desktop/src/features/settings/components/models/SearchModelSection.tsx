import type { EmbeddingIndexStatus } from "@arden-hq/protocol/embeddings";
import type { LocalModelInfo, LocalModelsStatus } from "@arden-hq/protocol/local-models";
import {
  MODEL_ENDPOINT_SLOT,
  SEARCH_ENDPOINT_MODEL_ID,
  type ChatModelEndpoint,
  type ModelEndpoint,
  type ModelEndpointKind
} from "@arden-hq/protocol/model-endpoints";
import { formatBytes, groupedCount } from "@arden-hq/std/count";
import { useState, type ChangeEvent, type ReactNode } from "react";
import { navigateToDestination } from "@/actions/navigation";
import { controlEmbeddingIndexApi, setEmbeddingModelApi } from "@/api/embeddings";
import { installLocalModelApi, removeLocalModelApi, stopLocalModelApi } from "@/api/localModels";
import { saveModelEndpointApi } from "@/api/modelEndpoints";
import { CardBlock, FieldPair, Section, Stack } from "@/components/layout/Layout";
import { SettingsRows } from "@/components/layout/SettingsRows";
import { Text } from "@/components/layout/Text";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Button } from "@/components/ui/Button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { Input } from "@/components/ui/Input";
import { LabeledField } from "@/components/ui/LabeledField";
import { Meter, MeterField } from "@/components/ui/Meter";
import { Select } from "@/components/ui/Select";
import { StatusMark } from "@/components/ui/StatusMark";
import {
  SettingsDataRow,
  SettingsError,
  SettingsLink,
  SettingsSegmented,
  SettingsSegmentRow,
  SettingsSettingRow
} from "@/features/settings/components/SettingsPage";
import {
  badWords,
  CHECK_WORDS_TONE,
  CHECKING,
  hintWords,
  hostOf,
  keepsKey,
  KEY_REFUSED,
  missingWords,
  unreachableWords,
  type CheckWords
} from "@/features/settings/lib/endpointCheck";
import {
  checkOf,
  draftOf,
  embeddingProvidersOf,
  ENDPOINT_MODES,
  keyRefused,
  openForm,
  savedEndpointOf,
  savedKeyAt,
  withEndpointMode,
  withEndpointProvider,
  type EndpointForm,
  type EndpointMode
} from "@/features/settings/lib/endpointForm";
import {
  downloadOf,
  freeBytesOf,
  indexEstimate,
  searchSourceOf,
  searchView,
  type ModelDownload,
  type SearchReindex,
  type SearchSource,
  type SearchView
} from "@/features/settings/lib/searchModel";
import { useEmbeddingStatus, useLocalModels, type useModelEndpoints } from "@/hooks/useModelReads";
import { useMutationState } from "@/hooks/useMutationState";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { useMirror } from "@/lib/react/useMirror";

const SEARCH_MODELS: Record<string, { readonly name: string; readonly sub: string }> = {
  "granite-embedding-97m-multilingual-r2-q8": {
    name: "Granite 97M",
    sub: "Small and fast. Many languages."
  }
};
const MODE_LABEL: Record<EndpointMode, string> = {
  provider: "Saved provider",
  custom: "Custom"
};
const SOURCE_OPTIONS: ReadonlyArray<{ value: SearchSource; label: string }> = [
  { value: "local", label: "On this Mac" },
  { value: "endpoint", label: "Provider" },
  { value: "off", label: "Off" }
];
const REINDEX_ACTION: Record<SearchReindex["kind"], string> = {
  run: "Pause",
  pause: "Resume",
  fail: "Retry"
};

const size = (n: number) => formatBytes(n, { base: 1000 });
const openStorage = (): void =>
  void navigateToDestination({ kind: "settings", tab: { kind: "tab", tab_id: "storage" } });
const minutesLeft = (etaSeconds: number) => {
  const left = Math.max(1, Math.round(etaSeconds / 60));
  return left === 1 ? "About 1 min left." : `About ${left} min left.`;
};

export function ModelStatus({
  word,
  tone
}: {
  word: string;
  tone?: "warn" | "bad" | undefined;
}): React.JSX.Element {
  return (
    <BlurSwap swapKey={`${tone ?? ""}${word.replace(/\d+%$/, "%")}`}>
      <StatusMark kind="word" tone={tone}>
        {word}
      </StatusMark>
    </BlurSwap>
  );
}

export function ModelRow({
  title,
  sub,
  status,
  end
}: {
  title: string;
  sub: ReactNode;
  status?: ReactNode;
  end?: ReactNode;
}): React.JSX.Element {
  return <SettingsDataRow columns="model" title={title} sub={sub} cell={status} end={end} />;
}

function ServiceSwitch<S extends string>({
  services,
  labels,
  value,
  onChange
}: {
  services: ReadonlyArray<S>;
  labels: Record<S, string>;
  value: S;
  onChange: (service: S) => void;
}): React.JSX.Element {
  return (
    <LabeledField label="Service">
      <SettingsSegmented
        fill
        label="Service"
        value={value}
        options={services.map((s) => ({ value: s, label: labels[s] }))}
        onChange={onChange}
      />
    </LabeledField>
  );
}

export function KeyField({
  value,
  keeps,
  optional = false,
  autoFocus = false,
  onChange
}: {
  value: string;
  keeps: boolean;
  optional?: boolean;
  autoFocus?: boolean;
  onChange: (key: string) => void;
}): React.JSX.Element {
  let placeholder = optional ? "Paste the key (optional)" : "Paste the key";
  if (keeps) placeholder = "Saved. Paste a new key to replace it.";
  return (
    <Input
      label="Key"
      autoFocus={autoFocus}
      size="sm"
      type="password"
      placeholder={placeholder}
      value={value}
      onChange={(e: ChangeEvent<HTMLInputElement>) => onChange(e.currentTarget.value)}
    />
  );
}

export function CheckLine({ words }: { words: CheckWords | undefined }): React.JSX.Element {
  let text: ReactNode = " ";
  if (words !== undefined && words.text !== "") {
    if (words.tone === CHECK_WORDS_TONE.hinted) text = words.text;
    else if (words.tone === CHECK_WORDS_TONE.running)
      text = <span className="dp-running-text">{words.text}</span>;
    else
      text = (
        <Text as="span" size="label" tone="bad">
          {words.text}
        </Text>
      );
  }
  return (
    <Text as="div" size="label" tone="muted" fill>
      <BlurSwap swapKey={words === undefined ? "" : `${words.tone}${words.text}`}>{text}</BlurSwap>
    </Text>
  );
}

function endpointCheckLine(
  form: EndpointForm,
  filled: boolean,
  host: string
): CheckWords | undefined {
  switch (form.check.kind) {
    case "checking":
      return CHECKING;
    case "works":
      return hintWords("Works. Reads text pages.");
    case "refused":
      return KEY_REFUSED;
    case "format":
      return badWords("The answer was not in the expected embeddings format.");
    case "unreachable":
      return unreachableWords(host);
    case "empty":
      if (filled) return undefined;
      if (form.mode === "provider") {
        if (form.providerId === "") return missingWords(["a provider"]);
        return missingWords(["the model"]);
      }
      if (form.url === "" || form.model === "") return missingWords(["the address", "the model"]);
      return missingWords([form.header ? "the header" : "the key"]);
  }
}

function EndpointFormBlock({
  kind,
  form,
  saved,
  providers,
  onChange,
  onSaved
}: {
  kind: ModelEndpointKind;
  form: EndpointForm;
  saved: ModelEndpoint | null;
  providers: ReadonlyArray<ChatModelEndpoint>;
  onChange: (next: EndpointForm) => void;
  onSaved: (endpoint: ModelEndpoint) => void;
}) {
  const edit = (patch: Partial<EndpointForm>) =>
    onChange({ ...form, ...patch, check: { kind: "empty" } });
  const draft = draftOf(form, saved);
  const filled = draft !== undefined;
  const activeProvider = providers.find((p) => p.id === form.providerId);
  const checkHost = form.mode === "provider" ? (activeProvider?.host ?? "") : hostOf(form.url);
  const check = () => {
    if (draft === undefined) return;
    onChange({ ...form, check: { kind: "checking" } });
    saveModelEndpointApi(kind, draft).then(
      (result) => {
        onChange({ ...form, check: checkOf(result) });
        if (result.result === "saved") onSaved(result.endpoint);
      },
      () => onChange({ ...form, check: { kind: "unreachable" } })
    );
  };
  return (
    <CardBlock kind="joined-form">
      {providers.length > 0 && (
        <ServiceSwitch
          services={ENDPOINT_MODES}
          labels={MODE_LABEL}
          value={form.mode}
          onChange={(mode) => onChange(withEndpointMode(form, mode, saved, providers))}
        />
      )}
      {form.mode === "provider" && providers.length > 0 ? (
        <Select
          label="Provider"
          size="sm"
          value={form.providerId}
          options={providers.map((p) => ({ value: p.id, label: p.group }))}
          onChange={(id) => {
            const chosen = providers.find((p) => p.id === id);
            if (chosen !== undefined) onChange(withEndpointProvider(form, chosen, saved));
          }}
        />
      ) : (
        <>
          <Input
            label="Address"
            size="sm"
            placeholder="https://…/v1"
            spellCheck={false}
            value={form.url}
            onChange={(e) => edit({ url: e.currentTarget.value })}
          />
          <Input label="Format" size="sm" readOnly value="OpenAI embeddings" />
          {form.header ? (
            <LabeledField label="Header">
              <FieldPair split="wide-end">
                <Input
                  size="sm"
                  placeholder="Name"
                  spellCheck={false}
                  aria-label="Header name"
                  value={form.headerName}
                  onChange={(e) => edit({ headerName: e.currentTarget.value })}
                />
                <Input
                  size="sm"
                  type="password"
                  placeholder="Value"
                  aria-label="Header value"
                  value={form.headerValue}
                  onChange={(e) => edit({ headerValue: e.currentTarget.value })}
                />
              </FieldPair>
            </LabeledField>
          ) : (
            <KeyField
              value={form.key}
              keeps={keepsKey({ url: form.url, savedKeyAt: savedKeyAt(saved) })}
              onChange={(key) => edit({ key })}
            />
          )}
        </>
      )}
      <Input
        label="Model"
        size="sm"
        placeholder="Model name"
        spellCheck={false}
        value={form.model}
        onChange={(e) => edit({ model: e.currentTarget.value })}
      />
      <Stack row nowrap gap="md">
        <CheckLine words={endpointCheckLine(form, filled, checkHost)} />
        {form.mode === "custom" && (
          <SettingsLink onClick={() => edit({ header: !form.header })}>
            {form.header ? "Use a key" : "Use a header"}
          </SettingsLink>
        )}
        <Button size="sm" disabled={!filled || form.check.kind === "checking"} onClick={check}>
          Check
        </Button>
      </Stack>
    </CardBlock>
  );
}

export function ModelSourceSections({
  endpoints
}: {
  endpoints: ReturnType<typeof useModelEndpoints>;
}): React.JSX.Element {
  const embedding = useEmbeddingStatus();
  const local = useLocalModels();
  const [failureTitle, setFailureTitle] = useState("");
  const { error: failure, run: runChange } = useMutationState();

  const installed =
    local.state.kind === LOAD_PHASE.ready
      ? local.state.value.models
          .filter((m) => m.install.state === "installed")
          .map((m) => m.id)
          .join(" ")
      : "";
  const { retry: retryEmbedding } = embedding;
  useMirror(installed, (models) => {
    if (models !== "") retryEmbedding();
  });

  const run =
    <T,>(title: string, apply: (change: () => Promise<T>) => Promise<void>) =>
    (change: () => Promise<T>) => {
      setFailureTitle(title);
      void runChange(() => apply(change));
    };

  return (
    <>
      {embedding.state.kind === LOAD_PHASE.failed && (
        <Section label="Search model">
          <SettingsError
            title="Couldn’t load the search model"
            message={embedding.state.message}
            onRetry={embedding.retry}
          />
        </Section>
      )}
      {embedding.state.kind === LOAD_PHASE.ready && (
        <SearchModelSection
          status={embedding.state.value}
          local={local.state.kind === LOAD_PHASE.ready ? local.state.value : undefined}
          endpoint={
            endpoints.state.kind === LOAD_PHASE.ready
              ? savedEndpointOf(endpoints.state.value.search)
              : undefined
          }
          providers={
            endpoints.state.kind === LOAD_PHASE.ready
              ? embeddingProvidersOf(endpoints.state.value.chat)
              : []
          }
          runIndex={run("Couldn’t change the search model", embedding.apply)}
          runLocal={run("Couldn’t change the download", local.apply)}
          onEndpointSaved={(endpoint) => {
            if (endpoints.state.kind !== LOAD_PHASE.ready) return;
            const current = endpoints.state.value;
            void endpoints.apply(() =>
              Promise.resolve({
                ...current,
                [endpoint.kind]: { state: MODEL_ENDPOINT_SLOT.saved, endpoint }
              })
            );
            retryEmbedding();
          }}
        />
      )}
      {failure !== null && <SettingsError title={failureTitle} message={failure} />}
    </>
  );
}

function downloadParts(
  dl: ModelDownload,
  bytes: number,
  plain: string,
  onDownload: () => void,
  onStop: () => void
): { sub: ReactNode; status?: ReactNode; end?: ReactNode } {
  switch (dl.kind) {
    case "downloading":
      return {
        sub: (
          <MeterField compact readout={`${size((bytes * dl.pct) / 100)} of ${size(bytes)}`}>
            <Meter value={dl.pct} label="Download" />
          </MeterField>
        ),
        status: <ModelStatus word={`Downloading ${Math.round(dl.pct)}%`} />,
        end: (
          <Button size="sm" variant="ghost" onClick={onStop}>
            Stop download
          </Button>
        )
      };
    case "stopped":
      return {
        sub: `Stopped at ${Math.round(dl.pct)}%. Resume continues from there.`,
        status: <ModelStatus word="Stopped" />,
        end: (
          <Button size="sm" onClick={onDownload}>
            Resume
          </Button>
        )
      };
    case "failed":
      return {
        sub: (
          <Text as="span" size="label" tone="bad">
            {dl.reason === "hash"
              ? "The file did not match. Arden deleted it. Try again."
              : `The connection stopped at ${Math.round(dl.pct)}%.`}
          </Text>
        ),
        status: <ModelStatus word="Download failed" tone="bad" />,
        end: (
          <Button size="sm" onClick={onDownload}>
            Retry
          </Button>
        )
      };
    case "no_space":
      return {
        sub: `Needs ${size(dl.neededBytes)}. This Mac has ${size(dl.freeBytes)} free.`,
        status: <ModelStatus word="Not enough space" tone="warn" />,
        end: (
          <Button size="sm" variant="ghost" onClick={openStorage}>
            Open Storage
          </Button>
        )
      };
    case "none":
      return {
        sub: `${plain} ${size(bytes)}.`,
        end: (
          <Button size="sm" onClick={onDownload}>
            Download
          </Button>
        )
      };
    case "installed":
      return { sub: `${plain} ${size(bytes)}.` };
  }
}

function modelRowStatus(view: SearchView, modelId: string, tight: boolean): ReactNode {
  if (view.active === modelId) return <ModelStatus word="In use" />;
  if (view.reindex?.to === modelId)
    return view.reindex.kind === "run" ? <ModelStatus word="Indexing" /> : undefined;
  if (tight) return <ModelStatus word="Not enough space" tone="warn" />;
  if (view.keptOff === modelId) return <ModelStatus word="Index kept" />;
  return undefined;
}

function SearchModelSection({
  status,
  local,
  endpoint,
  providers,
  runIndex,
  runLocal,
  onEndpointSaved
}: {
  status: EmbeddingIndexStatus;
  local: LocalModelsStatus | undefined;
  endpoint: ModelEndpoint | null | undefined;
  providers: ReadonlyArray<ChatModelEndpoint>;
  runIndex: (change: () => Promise<EmbeddingIndexStatus>) => void;
  runLocal: (change: () => Promise<LocalModelsStatus>) => void;
  onEndpointSaved: (endpoint: ModelEndpoint) => void;
}) {
  const [form, setForm] = useState<EndpointForm>();
  const [picked, setPicked] = useState<{ from: SearchSource; to: SearchSource }>();
  const view = searchView(status);
  const { active, reindex, keptOff } = view;
  const current = searchSourceOf(view);
  const source = picked?.from === current ? picked.to : current;
  const freeBytes = freeBytesOf(local) ?? undefined;
  const broken = active === SEARCH_ENDPOINT_MODEL_ID && keyRefused(endpoint ?? null);
  const verb = view.indexed === undefined ? "Indexing" : "Re-indexing";
  const bytesOf = (id: string) => view.indexBytes.get(id) ?? 0;

  const nameOf = (id: string): string =>
    id === SEARCH_ENDPOINT_MODEL_ID
      ? (endpoint?.model ?? "your endpoint")
      : (SEARCH_MODELS[id]?.name ?? local?.models.find((m) => m.id === id)?.name ?? id);
  const tightBy = (id: string) => {
    if (freeBytes === undefined || view.indexed === id) return undefined;
    const needs = indexEstimate(view, id);
    return needs !== undefined && needs > freeBytes ? needs : undefined;
  };
  const tightSub = (id: string) => {
    const needs = tightBy(id);
    return needs === undefined ? undefined : `Needs ${size(needs)} more while both indexes exist.`;
  };

  const choiceOrSpace = (modelId: string): ReactNode => {
    if (tightBy(modelId) !== undefined) {
      return (
        <Button size="sm" variant="ghost" onClick={openStorage}>
          Open Storage
        </Button>
      );
    }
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
        onConfirm={() => {
          if (modelId === SEARCH_ENDPOINT_MODEL_ID) setForm(undefined);
          runIndex(() => setEmbeddingModelApi({ model_id: modelId }));
        }}
      >
        Use
      </ConfirmAction>
    );
  };

  const downloadRow = (model: LocalModelInfo) => {
    const dl = downloadOf(model.install, freeBytesOf(local));
    const parts = downloadParts(
      dl,
      model.total_bytes,
      SEARCH_MODELS[model.id]?.sub ?? "",
      () => runLocal(() => installLocalModelApi(model.id)),
      () => runLocal(() => stopLocalModelApi(model.id))
    );
    if (dl.kind !== "installed") {
      return (
        <ModelRow
          key={model.id}
          title={model.name}
          sub={parts.sub}
          status={parts.status}
          end={parts.end}
        />
      );
    }
    const busyModel = active === model.id || reindex?.to === model.id;
    const indexNote =
      view.indexed === model.id ? ` This also deletes its index (${size(bytesOf(model.id))}).` : "";
    return (
      <ModelRow
        key={model.id}
        title={model.name}
        sub={tightSub(model.id) ?? parts.sub}
        status={modelRowStatus(view, model.id, tightBy(model.id) !== undefined)}
        end={
          busyModel ? undefined : (
            <>
              {choiceOrSpace(model.id)}
              <ConfirmAction
                label={`Remove ${model.name}`}
                description={`This frees ${size(model.total_bytes)}.${indexNote} You can download it again.`}
                confirmLabel="Remove model"
                onConfirm={() => runLocal(() => removeLocalModelApi(model.id))}
              />
            </>
          )
        }
      />
    );
  };

  const epWorks = form?.check.kind === "works";
  let epSub: ReactNode =
    providers.length > 0
      ? "Uses a saved provider, or a custom embeddings endpoint."
      : "OpenAI, Gemini, OpenRouter, or a custom embeddings endpoint.";
  if (broken) {
    epSub = (
      <Text as="span" size="label" tone="bad">
        The service stopped accepting the key. Until you fix it, search finds pages by their words.
      </Text>
    );
  } else if (endpoint) {
    const auth = endpoint.auth;
    const providerGroup =
      auth.kind === "provider" ? providers.find((p) => p.id === auth.providerId)?.group : undefined;
    epSub =
      tightSub(SEARCH_ENDPOINT_MODEL_ID) ??
      (form === undefined || epWorks
        ? `${endpoint.model} on ${providerGroup ?? hostOf(endpoint.baseUrl)}.`
        : epSub);
  }

  let epStatus: ReactNode;
  if (broken) epStatus = <ModelStatus word="Key refused" tone="bad" />;
  else if (endpoint)
    epStatus = modelRowStatus(
      view,
      SEARCH_ENDPOINT_MODEL_ID,
      tightBy(SEARCH_ENDPOINT_MODEL_ID) !== undefined
    );

  let epEnd: ReactNode;
  if (!endpoint && form === undefined) {
    epEnd = (
      <Button size="sm" onClick={() => setForm(openForm(null, providers))}>
        Set up
      </Button>
    );
  } else if (endpoint) {
    const inUse = active === SEARCH_ENDPOINT_MODEL_ID || reindex?.to === SEARCH_ENDPOINT_MODEL_ID;
    if (broken && form === undefined) {
      epEnd = (
        <Button size="sm" onClick={() => setForm(openForm(endpoint, providers))}>
          Fix
        </Button>
      );
    } else if (form !== undefined) {
      epEnd = epWorks && !inUse ? choiceOrSpace(SEARCH_ENDPOINT_MODEL_ID) : undefined;
    } else if (inUse) {
      epEnd = (
        <Button size="sm" variant="ghost" onClick={() => setForm(openForm(endpoint, providers))}>
          Edit
        </Button>
      );
    } else {
      epEnd = choiceOrSpace(SEARCH_ENDPOINT_MODEL_ID);
    }
  }

  let reindexHeading = "";
  if (reindex) {
    if (reindex.kind === "run") reindexHeading = `${verb} Wiki for ${nameOf(reindex.to)}`;
    else reindexHeading = reindex.kind === "pause" ? `${verb} paused` : `${verb} stopped`;
  }

  return (
    <Section label="Search model">
      <SettingsRows>
        {reindex && (
          <SettingsSettingRow
            title={<BlurSwap swapKey={reindex.kind}>{reindexHeading}</BlurSwap>}
            control={
              <>
                <Button
                  size="sm"
                  onClick={() =>
                    runIndex(() =>
                      controlEmbeddingIndexApi(reindex.kind === "run" ? "pause" : "resume")
                    )
                  }
                >
                  {REINDEX_ACTION[reindex.kind]}
                </Button>
                <ConfirmAction
                  label={`Stop ${verb.toLowerCase()}`}
                  description={`Arden drops the ${groupedCount(reindex.done)} pages it read.`}
                  confirmLabel={`Stop ${verb.toLowerCase()}`}
                  tone="neutral"
                  onConfirm={() =>
                    runIndex(() =>
                      view.indexed === undefined
                        ? setEmbeddingModelApi({ model_id: null, keep_index: false })
                        : controlEmbeddingIndexApi("cancel")
                    )
                  }
                >
                  Cancel
                </ConfirmAction>
              </>
            }
            progress={
              <Meter
                value={reindex.loading ? 0 : reindex.done}
                max={reindex.total}
                tone={reindex.kind === "run" ? "accent" : "neutral"}
                label="Re-index"
              />
            }
            detail={
              <>
                {reindex.kind === "fail" && (
                  <Text as="span" size="label" tone="bad">
                    The search model stopped working.{" "}
                  </Text>
                )}
                {reindex.loading ? (
                  `Loading ${nameOf(reindex.to)}…`
                ) : (
                  <>
                    {`${groupedCount(reindex.done)} of ${groupedCount(reindex.total)} pages.`}{" "}
                    {reindex.kind === "run" && reindex.etaSeconds !== undefined
                      ? minutesLeft(reindex.etaSeconds)
                      : null}
                  </>
                )}
              </>
            }
          />
        )}
        <SettingsSegmentRow
          title="Source"
          label="Search model source"
          detail={
            source === "off" && keptOff
              ? `${nameOf(keptOff)} index kept, ${size(bytesOf(keptOff))}.`
              : null
          }
          value={source}
          options={SOURCE_OPTIONS}
          onChange={(to) => setPicked({ from: current, to })}
        />
        {source === "local" &&
          (local?.models ?? []).filter((m) => m.kind === "embedding").map(downloadRow)}
        {source === "endpoint" && endpoint !== undefined && (
          <ModelRow title="Search provider" sub={epSub} status={epStatus} end={epEnd} />
        )}
        {source === "endpoint" && endpoint !== undefined && form !== undefined && (
          <EndpointFormBlock
            kind="search"
            form={form}
            saved={endpoint}
            providers={providers}
            onChange={setForm}
            onSaved={onEndpointSaved}
          />
        )}
        {source === "off" && active !== undefined && (
          <ModelRow
            title="Off"
            sub={null}
            end={
              <ConfirmAction
                label="Turn off the search model"
                triggerVariant="secondary"
                tone="neutral"
                description={`If you keep the index for ${nameOf(active)}, it can come back at once.`}
                disabled={reindex !== undefined}
                choices={[
                  {
                    label: `Delete ${size(bytesOf(active))}`,
                    tone: "danger",
                    onSelect: () =>
                      runIndex(() => setEmbeddingModelApi({ model_id: null, keep_index: false }))
                  },
                  {
                    label: "Keep index",
                    primary: true,
                    onSelect: () =>
                      runIndex(() => setEmbeddingModelApi({ model_id: null, keep_index: true }))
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
