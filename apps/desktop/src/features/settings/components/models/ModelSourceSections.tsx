import { useState } from "react";
import { useMirror } from "@/lib/react/useMirror";
import { Section } from "@/components/layout/Layout";
import { MODEL_ENDPOINT_SLOT, type ModelEndpoint } from "@arden-hq/protocol/model-endpoints";
import { savedEndpointOf } from "@/features/settings/lib/endpointForm";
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
import { useMutationState } from "@/hooks/useMutationState";
import { LOCAL_MODEL_INSTALL_STATE } from "@/lib/protocolValues/local-models";
import { MODEL_ENDPOINT_KIND } from "@/lib/protocolValues/model-endpoints";
import { LOAD_PHASE } from "@/lib/data/loadView";

export function ModelSourceSections(): React.JSX.Element {
  const embedding = useEmbeddingStatus();
  const local = useLocalModels();
  const endpoints = useModelEndpoints();
  const decision = useDecisionStatus();
  const [failureTitle, setFailureTitle] = useState("");
  const { error: failure, run: runChange } = useMutationState();

  const installed =
    local.state.kind === LOAD_PHASE.ready
      ? local.state.value.models
          .filter((model) => model.install.state === LOCAL_MODEL_INSTALL_STATE.installed)
          .map((model) => model.id)
          .join(" ")
      : "";
  const { retry: retryEmbedding } = embedding;
  const { retry: retryDecision } = decision;
  useMirror(installed, (models) => {
    if (models === "") return;
    retryEmbedding();
    retryDecision();
  });

  const run =
    <T,>(title: string, apply: (change: () => Promise<T>) => Promise<void>) =>
    (change: () => Promise<T>) => {
      setFailureTitle(title);
      void runChange(() => apply(change));
    };
  const savedEndpoint = (endpoint: ModelEndpoint) => {
    if (endpoints.state.kind !== LOAD_PHASE.ready) return;
    const current = endpoints.state.value;
    void endpoints.apply(() =>
      Promise.resolve({
        ...current,
        [endpoint.kind]: { state: MODEL_ENDPOINT_SLOT.saved, endpoint }
      })
    );
    if (endpoint.kind === MODEL_ENDPOINT_KIND.search) retryEmbedding();
    else retryDecision();
  };
  const localStatus = local.state.kind === LOAD_PHASE.ready ? local.state.value : undefined;
  const endpointsValue =
    endpoints.state.kind === LOAD_PHASE.ready ? endpoints.state.value : undefined;

  return (
    <>
      {embedding.state.kind === LOAD_PHASE.failed && (
        <Section label="Search model">
          <SettingsError
            title="Couldn’t load the search model"
            message={settingsErrorMessage(embedding.state.message)}
            onRetry={embedding.retry}
          />
        </Section>
      )}
      {embedding.state.kind === LOAD_PHASE.ready && (
        <SearchModelSection
          status={embedding.state.value}
          local={localStatus}
          endpoint={
            endpointsValue === undefined ? undefined : savedEndpointOf(endpointsValue.search)
          }
          runIndex={run("Couldn’t change the search model", embedding.apply)}
          runLocal={run("Couldn’t change the download", local.apply)}
          onEndpointSaved={savedEndpoint}
        />
      )}
      {decision.state.kind === LOAD_PHASE.ready && endpointsValue !== undefined && (
        <DecisionModelSections
          decision={decision.state.value}
          local={localStatus}
          endpoint={savedEndpointOf(endpointsValue.decision)}
          runDecision={run("Couldn’t change the decision model", decision.apply)}
          runLocal={run("Couldn’t change the download", local.apply)}
          onEndpointSaved={savedEndpoint}
        />
      )}
      {failure !== null && <SettingsError title={failureTitle} message={failure} />}
    </>
  );
}
