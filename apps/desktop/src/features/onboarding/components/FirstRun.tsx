import { ICON } from "@/lib/theme/icons";
import { useEffect, useState, type ReactNode } from "react";
import { FirstRunColumn, FirstRunPage } from "@/components/layout/OnboardingLayout";
import "@/features/onboarding/onboarding.css";
import { AiBrain01, Monitor, ShieldCheck } from "@/components/icons";
import { codexBridge, linksBridge } from "@/lib/desktop/bridge";
import { useStore } from "@/stores";
import type { OnboardingStep } from "@/stores/types";
import { ChatGptStep } from "@/features/onboarding/components/ChatGptStep";
import { ModelsStep } from "@/features/onboarding/components/ModelsStep";
import { PrimaryAction } from "@/features/onboarding/components/FirstRunParts";

type FirstRunStep = Exclude<OnboardingStep, "space" | "done">;

const PRIVACY_POLICY_URL = "https://fromarden.com/privacy";

export function FirstRun({ step }: { readonly step: FirstRunStep }) {
  const known = useExistingInstallCheck(step);
  return (
    <div className="first-run scroll-frame">
      {/* One page element while the install check runs and after, so the
          edge stays on the box that scrolls. */}
      <FirstRunPage known={known}>
        {known && (
          <FirstRunColumn key={step}>
            <StepBody step={step} />
          </FirstRunColumn>
        )}
      </FirstRunPage>
    </div>
  );
}

function StepBody({ step }: { readonly step: FirstRunStep }) {
  switch (step) {
    case "privacy":
      return <PrivacyStep />;
    case "chatgpt":
      return <ChatGptStep />;
    case "models":
      return <ModelsStep />;
  }
}

function PrivacyStep() {
  const setPref = useStore((s) => s.setPref);
  const next = () => setPref("onboarding", "chatgpt");
  return (
    <>
      <h1 className="first-run__title">Arden keeps your thread.</h1>
      <p className="first-run__line">Before we start, here is where your things go.</p>
      <ul className="first-run__facts">
        <Fact icon={<Monitor size={ICON.MD} />}>
          Your chats, memory and tasks stay on this Mac.
        </Fact>
        <Fact icon={<AiBrain01 size={ICON.MD} />}>
          To think, Arden sends your messages and what it reads to OpenAI, through your ChatGPT
          plan.
        </Fact>
        <Fact icon={<ShieldCheck size={ICON.MD} />}>
          Before a step changes anything, Arden checks it, and asks you when it isn&apos;t sure.
        </Fact>
      </ul>
      <p className="first-run__line">
        You can see what&apos;s stored, and clean it up, in Settings → Data → Storage.
      </p>
      <div className="first-run__foot">
        <div className="first-run__slot">
          <PrimaryAction onActivate={next}>Continue</PrimaryAction>
        </div>
        <a
          href={PRIVACY_POLICY_URL}
          className="first-run__link"
          onClick={(event) => {
            event.preventDefault();
            void linksBridge().openExternal(PRIVACY_POLICY_URL);
          }}
        >
          Privacy policy
        </a>
      </div>
    </>
  );
}

function Fact({ icon, children }: { readonly icon: ReactNode; readonly children: ReactNode }) {
  return (
    <li>
      <span aria-hidden>{icon}</span>
      <span>{children}</span>
    </li>
  );
}

function useExistingInstallCheck(step: FirstRunStep): boolean {
  const setPref = useStore((s) => s.setPref);
  const [known, setKnown] = useState(step !== "privacy");
  useEffect(() => {
    if (step !== "privacy") return;
    let disposed = false;
    void codexBridge()
      .status()
      .then((status) => {
        if (disposed) return;
        if (status.state === "connected") setPref("onboarding", "done");
        else setKnown(true);
      })
      .catch(() => {
        if (!disposed) setKnown(true);
      });
    return () => {
      disposed = true;
    };
  }, [step, setPref]);
  return known;
}
