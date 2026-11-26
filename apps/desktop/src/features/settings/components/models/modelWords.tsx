import { Meter, MeterField } from "@/components/ui/Meter";
import { Text } from "@/components/layout/Text";
import type { ReactNode } from "react";
import { APP_DESTINATION_KIND, SETTINGS_DESTINATION_TAB } from "@/lib/protocolValues/misc";
import { navigateToDestination } from "@/actions/navigation";
import { Button } from "@/components/ui/Button";
import { ModelStatus } from "@/features/settings/components/models/ModelParts";
import {
  type ModelDownload,
  MODEL_DOWNLOAD_KIND,
  MODEL_DOWNLOAD_FAILURE
} from "@/features/settings/lib/localModels";
import { formatBytes } from "@arden-hq/std/count";

export const hostOf = (url: string): string => url.replace(/^https?:\/\//, "").replace(/\/.*$/, "");

export const openStorage = (): void =>
  void navigateToDestination({
    kind: APP_DESTINATION_KIND.settings,
    tab: { kind: SETTINGS_DESTINATION_TAB.tab, tab_id: "storage" }
  });

export interface DownloadParts {
  readonly sub: ReactNode;
  readonly status: ReactNode;
  readonly end: ReactNode;
}

export function downloadParts({
  download,
  bytes,
  plain,
  onDownload,
  onStop
}: {
  download: ModelDownload;
  bytes: number;
  plain: string;
  onDownload: () => void;
  onStop: () => void;
}): DownloadParts {
  switch (download.kind) {
    case MODEL_DOWNLOAD_KIND.downloading:
      return {
        sub: (
          <MeterField
            compact
            readout={`${formatBytes((bytes * download.pct) / 100, { base: 1000 })} of ${formatBytes(bytes, { base: 1000 })}`}
          >
            <Meter value={download.pct} label="Download" />
          </MeterField>
        ),
        status: <ModelStatus word={`Downloading ${Math.round(download.pct)}%`} />,
        end: (
          <Button size="sm" variant="ghost" onClick={onStop}>
            Stop download
          </Button>
        )
      };
    case MODEL_DOWNLOAD_KIND.stopped:
      return {
        sub: `Stopped at ${Math.round(download.pct)}%. Resume continues from there.`,
        status: <ModelStatus word="Stopped" />,
        end: (
          <Button size="sm" onClick={onDownload}>
            Resume
          </Button>
        )
      };
    case MODEL_DOWNLOAD_KIND.failed:
      return {
        sub: (
          <Text as="span" size="label" tone="bad">
            {download.reason === MODEL_DOWNLOAD_FAILURE.hash
              ? "The file did not match. Arden deleted it. Try again."
              : `The connection stopped at ${Math.round(download.pct)}%.`}
          </Text>
        ),
        status: <ModelStatus word="Download failed" tone="bad" />,
        end: (
          <Button size="sm" onClick={onDownload}>
            Retry
          </Button>
        )
      };
    case MODEL_DOWNLOAD_KIND.noSpace:
      return {
        sub: `Needs ${formatBytes(download.neededBytes, { base: 1000 })}. This Mac has ${formatBytes(download.freeBytes, { base: 1000 })} free.`,
        status: <ModelStatus word="Not enough space" tone="warn" />,
        end: (
          <Button size="sm" variant="ghost" onClick={openStorage}>
            Open Storage
          </Button>
        )
      };
    case MODEL_DOWNLOAD_KIND.none:
      return {
        sub: `${plain} ${formatBytes(bytes, { base: 1000 })}.`,
        status: undefined,
        end: (
          <Button size="sm" onClick={onDownload}>
            Download
          </Button>
        )
      };
    case MODEL_DOWNLOAD_KIND.installed:
      return {
        sub: `${plain} ${formatBytes(bytes, { base: 1000 })}.`,
        status: undefined,
        end: undefined
      };
  }
}
