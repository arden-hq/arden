import { formatClock } from "@arden-hq/std/time";
import type { ServiceMigration } from "@/lib/desktop/serviceLifecycle";
import {
  RESTART_ATTEMPTS,
  type ServiceFailure,
  type ServiceFailureReason
} from "@/lib/desktop/serviceScreen";

type CantStartAction = "retry" | "download";

export interface CantStartCopy {
  readonly title: string;
  readonly lead: string | undefined;
  readonly what: string;
  readonly primary: { readonly label: string; readonly action: CantStartAction };
}

function newerVersionOf(detail: string | undefined): string | undefined {
  return detail === undefined
    ? undefined
    : /last opened by Arden (\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/.exec(detail)?.[1];
}

export function cantStartCopy(
  failure: ServiceFailure,
  { version }: { readonly version: string }
): CantStartCopy {
  const retry = { label: "Try again", action: "retry" } as const;
  switch (failure.reason) {
    case "storage_failed":
      return {
        title: "Arden couldn’t open your data",
        lead: undefined,
        what: "Something in Arden’s data on this Mac stopped it from starting. Your chats and files are still there. Try again. If it keeps happening, send us a report.",
        primary: retry
      };
    case "crashed":
      return {
        title: "Arden stopped while starting",
        lead: undefined,
        what: "It stopped three times in a row. Your data is safe. Try again, or send a report so we can see why.",
        primary: retry
      };
    case "start_timeout":
      return {
        title: "Arden is taking too long to start",
        lead: undefined,
        what: "It didn’t answer within a minute. Your Mac may be busy. Try again in a moment.",
        primary: retry
      };
    case "start_failed":
      return {
        title: "Arden couldn’t start",
        lead: undefined,
        what: "It didn’t open. Try again. If it keeps happening, send us a report.",
        primary: retry
      };
    case "data_newer": {
      const needed = newerVersionOf(failure.detail);
      return needed === undefined
        ? {
            title: "This data needs a newer Arden",
            lead: undefined,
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
        lead: undefined,
        what: "The update rolled back and your data is unchanged. Try again, or send us a report and we’ll fix it.",
        primary: retry
      };
    case "incompatible_daemon":
      return {
        title: "This copy of Arden is incomplete",
        lead: undefined,
        what: "Two parts of the app don’t match, usually after a half-finished update. Download Arden again and replace this copy. Your data stays as it is.",
        primary: { label: "Download Arden", action: "download" }
      };
  }
}

function supervisorRetries(reason: ServiceFailureReason): boolean {
  return reason !== "data_newer" && reason !== "schema_convert_failed";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function failureTime(at: number): string {
  const date = new Date(at);
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}, ${formatClock(date)}`;
}

export function failureDetails(
  failure: ServiceFailure,
  { version, system }: { readonly version: string; readonly system: string }
): string {
  return [
    `reason   ${failure.reason}`,
    `detail   ${failure.detail ?? "—"}`,
    `version  Arden ${version}`,
    `system   ${system}`,
    `time     ${failureTime(failure.at)}`,
    supervisorRetries(failure.reason)
      ? `tries    ${failure.restartAttempt} of ${RESTART_ATTEMPTS} (250 / 1000 / 3000 ms)`
      : "tries    none, this one doesn’t retry"
  ].join("\n");
}

export function attemptLabel(attempt: number): string | undefined {
  return attempt > 0
    ? `attempt ${Math.min(attempt, RESTART_ATTEMPTS)} of ${RESTART_ATTEMPTS}`
    : undefined;
}

export function migrationDetails(migration: ServiceMigration): string {
  return [
    `migration  ${migration.step} of ${migration.total}`,
    `name       ${migration.name}`
  ].join("\n");
}
