import "@/components/ui/setting-text.css";
import { useState } from "react";
import { formatBytes } from "@arden-hq/std/count";
import { installLocalModelApi } from "@/api/localModels";
import { AiBrain01, Monitor, ShieldCheck } from "@/components/icons";
import { IconList, IconListItem } from "@/components/layout/IconList";
import { FirstRunColumn, FirstRunPage } from "@/components/layout/OnboardingLayout";
import { Text } from "@/components/layout/Text";
import { ViewFill } from "@/components/layout/ViewFill";
import { Badge } from "@/components/ui/Badge";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Button } from "@/components/ui/Button";
import { ExternalLink } from "@/components/ui/ExternalLink";
import { InlineError } from "@/components/ui/InlineError";
import { SwitchControl } from "@/components/ui/SwitchControl";
import { codexHint, useCodexAccount } from "@/hooks/useCodexAccount";
import { useLocalModels } from "@/hooks/useModelReads";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { codexBridge } from "@/lib/desktop/bridge";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import type { OnboardingStep } from "@/stores/pref-types";
import { PrimaryAction, Swap } from "./FirstRunParts";

type FirstRunStep = Exclude<OnboardingStep, "kickoff" | "done">;
type ChatGptSlot = "loading" | "idle" | "waiting" | "connected" | "reset";

const PRIVACY_POLICY_URL = "https://fromarden.com/privacy";

export function FirstRun({ step }: { readonly step: FirstRunStep }): React.JSX.Element {
  const setPref = useStore((s) => s.setPref);
  const [known, setKnown] = useState(step !== "privacy");
  useAsyncWork(
    (signal) => {
      if (step !== "privacy") return;
      return codexBridge()
        .status()
        .then((status) => {
          if (signal.aborted) return;
          if (status.state === "connected") setPref("onboarding", "done");
          else setKnown(true);
        })
        .catch(() => {
          if (!signal.aborted) setKnown(true);
        });
    },
    [step, setPref]
  );

  return (
    <ViewFill place="page">
      <FirstRunPage known={known}>
        {known && (
          <FirstRunColumn key={step}>
            {step === "privacy" && <PrivacyStep />}
            {step === "chatgpt" && <ChatGptStep />}
            {step === "models" && <ModelsStep />}
          </FirstRunColumn>
        )}
      </FirstRunPage>
    </ViewFill>
  );
}

function PrivacyStep() {
  const setPref = useStore((s) => s.setPref);
  return (
    <>
      <Text as="h1" size="display" tone="ink" wrap="balance">
        Arden keeps your thread.
      </Text>
      <IconList>
        <IconListItem icon={<Monitor size={ICON.MD} />}>
          Your chats, memory and tasks stay on this Mac.
        </IconListItem>
        <IconListItem icon={<AiBrain01 size={ICON.MD} />}>
          To think, Arden sends your messages and what it reads to OpenAI, through your ChatGPT
          plan.
        </IconListItem>
        <IconListItem icon={<ShieldCheck size={ICON.MD} />}>
          Before a step changes anything, Arden checks it, and asks you when it isn&apos;t sure.
        </IconListItem>
      </IconList>
      <Text size="body" tone="muted">
        You can see what&apos;s stored, and clean it up, in Settings → Data → Storage.
      </Text>
      <div className="first-run__foot">
        <div className="first-run__slot">
          <PrimaryAction onActivate={() => setPref("onboarding", "chatgpt")}>
            Continue
          </PrimaryAction>
        </div>
        <ExternalLink quiet href={PRIVACY_POLICY_URL}>
          Privacy policy
        </ExternalLink>
      </div>
    </>
  );
}

function slotOf(status: CodexAuthStatus | null, busy: boolean): ChatGptSlot {
  if (status === null) return "loading";
  if (status.state === "connected") return "connected";
  if (status.state === "signing_in" || busy) return "waiting";
  if (status.state === "unavailable" && status.canReset) return "reset";
  return "idle";
}

function ChatGptStep() {
  const { status, busy, signIn, cancelSignIn, changeConnection } = useCodexAccount();
  const setPref = useStore((s) => s.setPref);
  const [cancelled, setCancelled] = useState(false);
  const slot = slotOf(status, busy);
  const problem = (slot === "idle" || slot === "reset") && !cancelled ? status?.message : undefined;

  return (
    <>
      <Text as="h1" size="display" tone="ink" wrap="balance">
        Connect your ChatGPT plan
      </Text>
      <Text size="body" tone="muted">
        Arden runs on the models in your plan.
      </Text>
      {slot === "connected" && (
        <Swap swapKey="connected" className="first-run__status">
          <div className="settings-setting-title">ChatGPT</div>
          <div className="settings-setting-detail">{codexHint(status)}</div>
        </Swap>
      )}
      {problem !== undefined && <InlineError>{problem}</InlineError>}
      <div className="first-run__foot">
        <Swap swapKey={slot} className="first-run__slot">
          {slot === "idle" && (
            <PrimaryAction
              disabled={status?.state === "unavailable"}
              onActivate={() => {
                setCancelled(false);
                void signIn();
              }}
            >
              Sign in
            </PrimaryAction>
          )}
          {slot === "reset" && (
            <PrimaryAction onActivate={() => void changeConnection()}>
              Clear saved login
            </PrimaryAction>
          )}
          {slot === "waiting" && (
            <>
              <Text size="label" tone="muted">
                Finish signing in in your browser.
              </Text>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setCancelled(true);
                  cancelSignIn();
                }}
              >
                Cancel
              </Button>
            </>
          )}
          {slot === "connected" && (
            <PrimaryAction onActivate={() => setPref("onboarding", "models")}>
              Continue
            </PrimaryAction>
          )}
        </Swap>
      </div>
    </>
  );
}

function ModelsStep() {
  const { state } = useLocalModels();
  const setPref = useStore((s) => s.setPref);
  const next = () => setPref("onboarding", "kickoff");
  const [downloadSearch, setDownloadSearch] = useState(true);
  const status = state.kind === LOAD_PHASE.ready ? state.value : undefined;
  const search = status?.models.find((model) => model.kind === "embedding");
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
                {formatBytes(search.total_bytes, { base: 1000 })}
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
