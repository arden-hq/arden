import { Spinner } from "@/components/ui/Spinner";
import { useCopy } from "@/hooks/useCopy";
import { serviceBridge } from "@/lib/desktop/bridge";
import { openProblemReport, type ServiceScreen } from "@/lib/desktop/serviceScreen";
import { useServiceAbout } from "@/lib/desktop/serviceAbout";
import { Button } from "@/components/ui/Button";
import { Disclosure } from "@/components/ui/Disclosure";
import { Copy, Download, Flag, RefreshCw, Sparkles } from "@/components/icons";
import { attemptLabel, cantStartCopy, failureDetails } from "./copy";
import "./serviceStatus.css";
import { ServiceColumn } from "@/components/layout/StatusLayout";
import { ICON } from "@/lib/theme/icons";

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
    if (copy.primary.action === "download") void serviceBridge().download();
    else void serviceBridge().restart();
  };
  return (
    <div className="service-fail" role="alert">
      <ServiceColumn entrance>
        <span className="service-fail__mark" aria-hidden>
          <Sparkles size={ICON.XL} />
        </span>
        <h1>{copy.title}</h1>
        <p className="service-fail__what">
          {copy.lead !== undefined && <b>{copy.lead}</b>}
          {copy.what}
        </p>
        <div className="service-fail__acts">
          {screen.retrying ? (
            <Button variant="primary" size="md" disabled>
              <Spinner tone="current" delay={false} />
              Trying again…
            </Button>
          ) : (
            <Button
              variant="primary"
              size="md"
              leadingIcon={copy.primary.action === "download" ? Download : RefreshCw}
              onClick={act}
            >
              {copy.primary.label}
            </Button>
          )}
          <Button variant="quiet" size="md" leadingIcon={Flag} onClick={() => openProblemReport()}>
            Report problem
          </Button>
          <Button
            variant="ghost"
            size="md"
            leadingIcon={Copy}
            onClick={() => void copyDetails(details)}
          >
            {copied ? "Details copied" : "Copy details"}
          </Button>
        </div>
        <span className="service-fail__retrying" aria-live="polite">
          {attempt === undefined ? "" : attempt.charAt(0).toUpperCase() + attempt.slice(1)}
        </span>
        <div className="service-fail__details">
          <Disclosure label="Details" align="center">
            <div className="service-fail__tech">{details}</div>
          </Disclosure>
        </div>
      </ServiceColumn>
    </div>
  );
}
