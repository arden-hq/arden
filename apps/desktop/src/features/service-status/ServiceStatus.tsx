import { useState } from "react";
import { AnimatePresence, motion, useReducedMotionConfig } from "motion/react";
import { formatClock } from "@arden-hq/std/time";
import { LoadingOrb } from "@/components/domain/space-mark/LoadingOrb";
import { Sparkles } from "@/components/icons";
import { IconTile } from "@/components/layout/IconTile";
import { ServiceColumn } from "@/components/layout/StatusLayout";
import { Text } from "@/components/layout/Text";
import { BannerText, TopBanner } from "@/components/layout/TopBanner";
import { ViewFill } from "@/components/layout/ViewFill";
import { Button } from "@/components/ui/Button";
import { CodeWell } from "@/components/ui/CodeWell";
import { Disclosure } from "@/components/ui/Disclosure";
import { Meter, MeterField } from "@/components/ui/Meter";
import { Spinner } from "@/components/ui/Spinner";
import { StatusMark } from "@/components/ui/StatusMark";
import { useLoadingSlot } from "@/components/ui/useLoadingSlot";
import { useCopy } from "@/hooks/useCopy";
import { serviceBridge } from "@/lib/desktop/bridge";
import { useServiceAbout } from "@/lib/desktop/serviceAbout";
import type { ServiceMigration } from "@/lib/desktop/serviceLifecycle";
import {
  openProblemReport,
  RESTART_ATTEMPTS,
  SERVICE_SCREEN_KIND,
  serviceScreenStore,
  useServiceScreen,
  type ServiceFailure,
  type ServiceScreen
} from "@/lib/desktop/serviceScreen";
import { MONTH_LABELS } from "@/lib/format/calendarWords";
import { LOADER_EXIT_TRANSITION, MOTION, ROUTE_FADE_TRANSITION } from "@/lib/motion/tokens";
import { useTimeout } from "@/lib/react/useTimeout";
import { ICON } from "@/lib/theme/icons";

const BACK_NOTE_MS = 2_000;

interface CantStartCopy {
  readonly title: string;
  readonly lead?: string;
  readonly what: string;
  readonly primary: { readonly label: string; readonly action: "retry" | "download" };
}

function cantStartCopy(failure: ServiceFailure, version: string): CantStartCopy {
  const retry = { label: "Try again", action: "retry" } as const;
  switch (failure.reason) {
    case "storage_failed":
      return {
        title: "Arden couldn’t open your data",
        what: "Something in Arden’s data on this Mac stopped it from starting. Your chats and files are still there. Try again. If it keeps happening, send us a report.",
        primary: retry
      };
    case "crashed":
      return {
        title: "Arden stopped while starting",
        what: "It stopped three times in a row. Your data is safe. Try again, or send a report so we can see why.",
        primary: retry
      };
    case "start_timeout":
      return {
        title: "Arden is taking too long to start",
        what: "It didn’t answer within a minute. Your Mac may be busy. Try again in a moment.",
        primary: retry
      };
    case "start_failed":
      return {
        title: "Arden couldn’t start",
        what: "It didn’t open. Try again. If it keeps happening, send us a report.",
        primary: retry
      };
    case "data_newer": {
      const needed =
        failure.detail === undefined
          ? undefined
          : /last opened by Arden (\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/.exec(failure.detail)?.[1];
      return needed === undefined
        ? {
            title: "This data needs a newer Arden",
            what: `A newer Arden last opened your data, and this is ${version}. Install the newest Arden to open it.`,
            primary: { label: "Download Arden", action: "download" }
          }
        : {
            title: "This data needs a newer Arden",
            lead: `Arden ${needed}`,
            what: ` last opened your data, and this is ${version}. Install Arden ${needed} or newer to open it.`,
            primary: { label: `Download Arden ${needed}`, action: "download" }
          };
    }
    case "schema_convert_failed":
      return {
        title: "Arden couldn’t update your data",
        what: "The update rolled back and your data is unchanged. Try again, or send us a report and we’ll fix it.",
        primary: retry
      };
    case "incompatible_daemon":
      return {
        title: "This copy of Arden is incomplete",
        what: "Two parts of the app don’t match, usually after a half-finished update. Download Arden again and replace this copy. Your data stays as it is.",
        primary: { label: "Download Arden", action: "download" }
      };
  }
}

function failureDetails(
  failure: ServiceFailure,
  { version, system }: { readonly version: string; readonly system: string }
): string {
  const date = new Date(failure.at);
  const retries = failure.reason !== "data_newer" && failure.reason !== "schema_convert_failed";
  return [
    `reason   ${failure.reason}`,
    `detail   ${failure.detail ?? "—"}`,
    `version  Arden ${version}`,
    `system   ${system}`,
    `time     ${date.getDate()} ${MONTH_LABELS[date.getMonth()]} ${date.getFullYear()}, ${formatClock(date)}`,
    retries
      ? `tries    ${failure.restartAttempt} of ${RESTART_ATTEMPTS} (250 / 1000 / 3000 ms)`
      : "tries    none, this one doesn’t retry"
  ].join("\n");
}

const attemptLabel = (attempt: number): string | undefined =>
  attempt > 0 ? `attempt ${Math.min(attempt, RESTART_ATTEMPTS)} of ${RESTART_ATTEMPTS}` : undefined;

const migrationDetails = (migration: ServiceMigration): string =>
  [`migration  ${migration.step} of ${migration.total}`, `name       ${migration.name}`].join("\n");

export function ServiceBanner({
  sidebarHidden
}: {
  readonly sidebarHidden: boolean;
}): React.JSX.Element {
  const screen = useServiceScreen();
  useTimeout(
    () => serviceScreenStore.settleBack(),
    screen.kind === SERVICE_SCREEN_KIND.back ? BACK_NOTE_MS : null
  );
  return (
    <AnimatePresence>
      {(screen.kind === SERVICE_SCREEN_KIND.outage || screen.kind === SERVICE_SCREEN_KIND.back) && (
        <TopBanner
          key={screen.kind === SERVICE_SCREEN_KIND.outage ? screen.phase : "back"}
          sidebarHidden={sidebarHidden}
        >
          <BannerBody screen={screen} />
        </TopBanner>
      )}
    </AnimatePresence>
  );
}

function BannerBody({
  screen
}: {
  readonly screen: Extract<ServiceScreen, { kind: "outage" } | { kind: "back" }>;
}) {
  if (screen.kind === SERVICE_SCREEN_KIND.back)
    return (
      <>
        <StatusMark kind="dot" tone="ok" />
        <BannerText>Running again.</BannerText>
      </>
    );
  const restart = (label: string) => (
    <Button variant="primary" size="sm" onClick={() => void serviceBridge().restart()}>
      {label}
    </Button>
  );
  const report = (
    <Button variant="ghost" size="sm" onClick={() => openProblemReport()}>
      Report
    </Button>
  );
  switch (screen.phase) {
    case "stopped":
      return (
        <>
          <StatusMark kind="dot" tone="warn" />
          <BannerText>
            Arden stopped working. <span>Your chats are saved.</span>
          </BannerText>
          {report}
          {restart("Restart")}
        </>
      );
    case "restarting": {
      const attempt = attemptLabel(screen.attempt);
      return (
        <>
          <Spinner delay={false} />
          <BannerText>
            Arden is restarting… {attempt !== undefined && <span>{attempt}</span>}
          </BannerText>
        </>
      );
    }
    case "gaveup":
      return (
        <>
          <StatusMark kind="dot" tone="warn" />
          <BannerText>
            Arden couldn’t restart. <span>It stopped {Math.max(screen.attempt, 1)} times.</span>
          </BannerText>
          {report}
          {restart("Try again")}
        </>
      );
  }
}

export function ServiceCantStart({
  screen
}: {
  readonly screen: Extract<ServiceScreen, { kind: "cant-start" }>;
}): React.JSX.Element {
  const about = useServiceAbout();
  const [copied, copyDetails] = useCopy();
  const copy = cantStartCopy(screen.failure, about.version);
  const details = failureDetails(screen.failure, about);
  const attempt = screen.retrying ? attemptLabel(screen.attempt) : undefined;
  const act = () => {
    if (copy.primary.action === "download") void serviceBridge().download();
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

export function ServiceUpdating({ screen }: { readonly screen: ServiceScreen }): React.JSX.Element {
  const updating = screen.kind === SERVICE_SCREEN_KIND.updating ? screen.migration : undefined;
  const { shown } = useLoadingSlot(updating !== undefined);
  const [last, setLast] = useState<ServiceMigration | undefined>(updating);
  if (updating !== undefined && updating !== last) setLast(updating);
  const reduced = useReducedMotionConfig() ?? false;
  return (
    <AnimatePresence initial={false}>
      {shown && last !== undefined && (
        <motion.div
          key="updating"
          role="status"
          aria-live="polite"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{
            opacity: 0,
            transition: reduced ? { duration: MOTION.reduced } : LOADER_EXIT_TRANSITION
          }}
          transition={reduced ? { duration: MOTION.reduced } : ROUTE_FADE_TRANSITION}
        >
          <ViewFill place="cover">
            <ServiceColumn>
              <IconTile>
                <LoadingOrb />
              </IconTile>
              <Text as="h1" size="display" tone="ink" wrap="balance">
                Updating Arden’s data…
              </Text>
              <Text size="note" tone="muted" wrap="balance">
                This happens once after an update. Your chats and files are safe. Arden opens when
                it’s done.
              </Text>
              <div className="service-updating__progress">
                <MeterField readout={`Step ${last.step} of ${last.total}`}>
                  <Meter
                    value={last.step - 1}
                    max={last.total}
                    tone="ink"
                    label="Updating Arden’s data"
                  />
                </MeterField>
              </div>
              <div className="service-fail__details">
                <Disclosure label="Technical details" align="center">
                  <CodeWell>{migrationDetails(last)}</CodeWell>
                </Disclosure>
              </div>
            </ServiceColumn>
          </ViewFill>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
