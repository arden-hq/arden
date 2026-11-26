import { LOCAL_MODELS_FREE_SPACE } from "@arden-hq/protocol/local-models";
import "@/components/ui/setting-text.css";
import { useState } from "react";
import type { LocalModelInfo } from "@arden-hq/protocol/local-models";
import { installLocalModelApi } from "@/api/localModels";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Button } from "@/components/ui/Button";
import { SwitchControl } from "@/components/ui/SwitchControl";
import { PrimaryAction } from "@/features/onboarding/components/FirstRunParts";
import { LicenseLink } from "@/components/domain/LicenseLink";
import { useStore } from "@/stores";
import { useLocalModels } from "@/hooks/useModelReads";
import { Text } from "@/components/layout/Text";
import { Badge } from "@/components/ui/Badge";
import { formatBytes } from "@arden-hq/std/count";
import { LOCAL_MODEL_INFO_KIND } from "@/lib/protocolValues/local-models";
import { LOAD_PHASE } from "@/lib/data/loadView";

export function ModelsStep(): React.JSX.Element {
  const { state } = useLocalModels();
  const setPref = useStore((s) => s.setPref);
  const next = () => setPref("onboarding", "kickoff");
  const [choice, setChoice] = useState({ search: true, decision: false });
  const status = state.kind === LOAD_PHASE.ready ? state.value : undefined;
  const search = status?.models.find((model) => model.kind === LOCAL_MODEL_INFO_KIND.embedding);
  const decision = status?.models.find((model) => model.kind === LOCAL_MODEL_INFO_KIND.decision);
  const freeBytes =
    status?.freeSpace.kind === LOCAL_MODELS_FREE_SPACE.measured
      ? status.freeSpace.bytes
      : undefined;
  const lowSpace =
    decision !== undefined && freeBytes !== undefined && freeBytes < decision.totalBytes;
  const picked = [
    choice.search ? search : undefined,
    choice.decision && !lowSpace ? decision : undefined
  ].filter((model): model is LocalModelInfo => model !== undefined);
  const any = picked.length > 0;
  const download = () => {
    for (const model of picked) void installLocalModelApi(model.id).catch(() => undefined);
    next();
  };

  return (
    <>
      <Text as="h1" size="display" tone="ink" wrap="balance">
        Add models to this Mac
      </Text>
      <div className="first-run__models">
        {search && (
          <div className="first-run__model">
            <div className="min-w-0">
              <div className="settings-setting-title first-run__model-title">
                Search model
                <Badge variant="ghost">Recommended</Badge>
              </div>
              <div className="settings-setting-detail">
                {formatBytes(search.totalBytes, { base: 1000 })}
              </div>
            </div>
            <SwitchControl
              checked={choice.search}
              aria-label="Download the search model"
              onChange={(on) => setChoice({ ...choice, search: on })}
            />
          </div>
        )}
        {decision && (
          <div className="first-run__model">
            <div className="min-w-0">
              <div className="settings-setting-title first-run__model-title">
                Decision model
                <Badge variant="ghost">Optional</Badge>
              </div>
              <div className="settings-setting-detail">
                {lowSpace
                  ? `Needs ${formatBytes(decision.totalBytes, { base: 1000 })}. This Mac has ${formatBytes(freeBytes ?? 0, { base: 1000 })} free.`
                  : `Picks fast between fixed choices, like where the browser agent clicks. ${decision.name}, ${formatBytes(decision.totalBytes, { base: 1000 })}.`}{" "}
                <LicenseLink name={decision.license} url={decision.licenseUrl} />
              </div>
            </div>
            <SwitchControl
              checked={choice.decision && !lowSpace}
              disabled={lowSpace}
              aria-label="Download the decision model"
              onChange={(on) => setChoice({ ...choice, decision: on })}
            />
          </div>
        )}
      </div>
      <div className="first-run__foot">
        <div className="first-run__slot">
          <PrimaryAction onActivate={any ? download : next}>
            <BlurSwap swapKey={any ? "Download" : "Continue"}>
              {any ? "Download" : "Continue"}
            </BlurSwap>
          </PrimaryAction>
          {any && (
            <Button variant="ghost" size="sm" onClick={next}>
              Not now
            </Button>
          )}
        </div>
        <Text size="label" tone="muted">
          Downloads and indexing continue in the background. Settings → Models shows the progress.
        </Text>
      </div>
    </>
  );
}
