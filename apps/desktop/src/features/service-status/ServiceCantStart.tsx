import { Spinner } from "@/components/ui/Spinner";
import { useCopy } from "@/hooks/useCopy";
import { serviceBridge } from "@/lib/desktop/bridge";
import { openProblemReport, type ServiceScreen } from "@/lib/desktop/serviceScreen";
import { useServiceAbout } from "@/lib/desktop/serviceAbout";
import { Button } from "@/components/ui/Button";
import { Disclosure } from "@/components/ui/Disclosure";
import { Sparkles } from "@/components/icons";
import { attemptLabel, cantStartCopy, failureDetails } from "./copy";
import { ServiceColumn } from "@/components/layout/StatusLayout";
import { CodeWell } from "@/components/ui/CodeWell";
import { IconTile } from "@/components/layout/IconTile";
import { Text } from "@/components/layout/Text";
import { ViewFill } from "@/components/layout/ViewFill";
import { ICON } from "@/lib/theme/icons";
import { CANT_START_ACTION } from "@/features/service-status/copy";

export function ServiceCantStart({
  screen
}: {
  readonly screen: Extract<ServiceScreen, { kind: "cant-start" }>;
}): React.JSX.Element {
  const about = useServiceAbout();
  const [copied, copyDetails] = useCopy();
  const copy = cantStartCopy(screen.failure, { version: about.version });
  const details = failureDetails(screen.failure, about);
  const attempt = screen.retrying ? attemptLabel(screen.attempt) : undefined;
  const act = (): void => {
    if (copy.primary.action === CANT_START_ACTION.download) void serviceBridge().download();
    else void serviceBridge().restart();
  };
  return (
    <ViewFill place="screen" announce="alert">
      <ServiceColumn entrance>
        <IconTile>
          <Sparkles size={ICON.XL} />
        </IconTile>
        <Text as="h1" size="display" tone="ink" wrap="balance">
          {copy.title}
        </Text>
        <Text size="note" tone="muted" wrap="balance">
          {copy.lead !== undefined && <b>{copy.lead}</b>}
          {copy.what}
        </Text>
        <div className="service-fail__acts">
          {screen.retrying ? (
            <Button variant="primary" size="md" disabled>
              <Spinner tone="current" delay={false} />
              Trying again…
            </Button>
          ) : (
            <Button variant="primary" size="md" onClick={act}>
              {copy.primary.label}
            </Button>
          )}
          <Button variant="quiet" size="md" onClick={() => openProblemReport()}>
            Report problem
          </Button>
          <Button variant="ghost" size="md" onClick={() => void copyDetails(details)}>
            {copied ? "Details copied" : "Copy details"}
          </Button>
        </div>
        <Text as="span" size="meta" tone="muted" live>
          {attempt === undefined ? "" : attempt.charAt(0).toUpperCase() + attempt.slice(1)}
        </Text>
        <div className="service-fail__details">
          <Disclosure label="Details" align="center">
            <CodeWell>{details}</CodeWell>
          </Disclosure>
        </div>
      </ServiceColumn>
    </ViewFill>
  );
}
