import { ExternalLink } from "@/components/ui/ExternalLink";
import type { ValueTable } from "@/lib/valueTable";
import { ICON } from "@/lib/theme/icons";
import { useState } from "react";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { FirstRunColumn, FirstRunPage } from "@/components/layout/OnboardingLayout";
import { IconList, IconListItem } from "@/components/layout/IconList";
import { Text } from "@/components/layout/Text";
import { ViewFill } from "@/components/layout/ViewFill";
import { AiBrain01, Monitor, ShieldCheck } from "@/components/icons";
import { codexBridge } from "@/lib/desktop/bridge";
import { useStore } from "@/stores";
import type { OnboardingStep } from "@/stores/pref-types";
import { ChatGptStep } from "@/features/onboarding/components/ChatGptStep";
import { ModelsStep } from "@/features/onboarding/components/ModelsStep";
import { PrimaryAction } from "@/features/onboarding/components/FirstRunParts";
import { CODEX_AUTH_STATE } from "@/lib/desktop/bridgeValues";

type FirstRunStep = Exclude<OnboardingStep, "kickoff" | "done">;

const FIRST_RUN_STEP: ValueTable<FirstRunStep> = {
  models: "models",
  chatgpt: "chatgpt",
  privacy: "privacy"
};

const PRIVACY_POLICY_URL = "https://fromarden.com/privacy";

export function FirstRun({ step }: { readonly step: FirstRunStep }): React.JSX.Element {
  const known = useExistingInstallCheck(step);
  return (
    <ViewFill place="page">
      <FirstRunPage known={known}>
        {known && (
          <FirstRunColumn key={step}>
            <StepBody step={step} />
          </FirstRunColumn>
        )}
      </FirstRunPage>
    </ViewFill>
  );
}

function StepBody({ step }: { readonly step: FirstRunStep }) {
  switch (step) {
    case FIRST_RUN_STEP.privacy:
      return <PrivacyStep />;
    case FIRST_RUN_STEP.chatgpt:
      return <ChatGptStep />;
    case FIRST_RUN_STEP.models:
      return <ModelsStep />;
  }
}

function PrivacyStep() {
  const setPref = useStore((s) => s.setPref);
  const next = () => setPref("onboarding", "chatgpt");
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
          <PrimaryAction onActivate={next}>Continue</PrimaryAction>
        </div>
        <ExternalLink quiet href={PRIVACY_POLICY_URL}>
          Privacy policy
        </ExternalLink>
      </div>
    </>
  );
}

function useExistingInstallCheck(step: FirstRunStep): boolean {
  const setPref = useStore((s) => s.setPref);
  const [known, setKnown] = useState(step !== FIRST_RUN_STEP.privacy);
  useAsyncWork(
    (signal) => {
      if (step !== FIRST_RUN_STEP.privacy) return;
      return codexBridge()
        .status()
        .then((status) => {
          if (signal.aborted) return;
          if (status.state === CODEX_AUTH_STATE.connected) setPref("onboarding", "done");
          else setKnown(true);
        })
        .catch(() => {
          if (!signal.aborted) setKnown(true);
        });
    },
    [step, setPref]
  );
  return known;
}
