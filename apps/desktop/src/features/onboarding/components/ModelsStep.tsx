import "@/components/ui/setting-text.css";
import { useState } from "react";
import { installLocalModelApi } from "@/api/localModels";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Button } from "@/components/ui/Button";
import { SwitchControl } from "@/components/ui/SwitchControl";
import { PrimaryAction } from "@/features/onboarding/components/FirstRunParts";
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
  const [downloadSearch, setDownloadSearch] = useState(true);
  const status = state.kind === LOAD_PHASE.ready ? state.value : undefined;
  const search = status?.models.find((model) => model.kind === LOCAL_MODEL_INFO_KIND.embedding);
  const any = downloadSearch && search !== undefined;
  const download = () => {
    if (search !== undefined && downloadSearch)
      void installLocalModelApi(search.id).catch(() => undefined);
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
              checked={downloadSearch}
              aria-label="Download the search model"
              onChange={setDownloadSearch}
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
