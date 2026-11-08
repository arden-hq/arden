import { useEffect, useState } from "react";
import { Section } from "@/components/layout/Layout";
import type { ModelEndpoint } from "@arden-hq/protocol/model-endpoints";
import { SettingsError } from "@/features/settings/components/SettingsPage";
import { DecisionModelSections } from "@/features/settings/components/models/DecisionModelSections";
import { SearchModelSection } from "@/features/settings/components/models/SearchModelSection";
import {
  useDecisionStatus,
  useEmbeddingStatus,
  useLocalModels,
  useModelEndpoints
} from "@/hooks/useModelReads";
import { settingsErrorMessage } from "@/features/settings/lib/settingsLoadState";
import { userErrorText } from "@/lib/format/userErrorText";

type Failure = { readonly title: string; readonly message: string } | undefined;

export function ModelSourceSections() {
  const embedding = useEmbeddingStatus();
  const local = useLocalModels();
  const endpoints = useModelEndpoints();
  const decision = useDecisionStatus();
  const [failure, setFailure] = useState<Failure>(undefined);

  const installed =
    local.state.kind === "ready"
      ? local.state.value.models
          .filter((model) => model.install.state === "installed")
          .map((model) => model.id)
          .join(" ")
      : "";
  const { retry: retryEmbedding } = embedding;
  const { retry: retryDecision } = decision;
  useEffect(() => {
    if (installed === "") return;
    retryEmbedding();
    retryDecision();
    // oxlint-disable-next-line react-hooks-js/exhaustive-deps -- reread on a new install only
  }, [installed]);

  const run =
    <T,>(title: string, apply: (change: () => Promise<T>) => Promise<void>) =>
    (change: () => Promise<T>) => {
      setFailure(undefined);
      apply(change).catch((cause: unknown) => setFailure({ title, message: userErrorText(cause) }));
    };
  const savedEndpoint = (endpoint: ModelEndpoint) => {
    if (endpoints.state.kind !== "ready") return;
    const current = endpoints.state.value;
    void endpoints.apply(() => Promise.resolve({ ...current, [endpoint.kind]: endpoint }));
    if (endpoint.kind === "search") retryEmbedding();
    else retryDecision();
  };
  const localStatus = local.state.kind === "ready" ? local.state.value : undefined;
  const endpointsValue = endpoints.state.kind === "ready" ? endpoints.state.value : undefined;

  return (
    <>
      {embedding.state.kind === "failed" && (
        <Section label="Search model">
          <SettingsError
            title="Couldn’t load the search model"
            message={settingsErrorMessage(embedding.state.message)}
            onRetry={embedding.retry}
          />
        </Section>
      )}
      {embedding.state.kind === "ready" && (
        <SearchModelSection
          status={embedding.state.value}
          local={localStatus}
          endpoint={endpointsValue?.search}
          runIndex={run("Couldn’t change the search model", embedding.apply)}
          runLocal={run("Couldn’t change the download", local.apply)}
          onEndpointSaved={savedEndpoint}
        />
      )}
      {decision.state.kind === "ready" && endpointsValue !== undefined && (
        <DecisionModelSections
          decision={decision.state.value}
          local={localStatus}
          endpoint={endpointsValue.decision}
          runDecision={run("Couldn’t change the decision model", decision.apply)}
          runLocal={run("Couldn’t change the download", local.apply)}
          onEndpointSaved={savedEndpoint}
        />
      )}
      {failure !== undefined && <SettingsError title={failure.title} message={failure.message} />}
    </>
  );
}
