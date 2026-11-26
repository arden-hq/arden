import { SettingsRows } from "@/components/layout/SettingsRows";
import { type Ref } from "react";

import { MoreRow } from "@/components/ui/PanelRows";
import { useFold } from "@/components/ui/useFold";
import { revealLocalPath } from "@/actions/localFiles";
import { getStorageFilesApi } from "@/api/storage";
import { Button } from "@/components/ui/Button";
import { Section } from "@/components/layout/Layout";
import { SettingsDataRow, SettingsEmpty, SettingsError, SettingsSkeleton } from "./SettingsPage";
import { useCachedRead } from "@/hooks/useCachedRead";
import { useMutationState } from "@/hooks/useMutationState";
import { userErrorText } from "@/lib/format/userErrorText";
import { formatBytes } from "@arden-hq/std/count";

export function StorageFilesSection({
  open,
  onOpenChange,
  ref
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ref?: Ref<HTMLDivElement>;
}): React.JSX.Element {
  const read = useCachedRead("storage-files", getStorageFilesApi);
  const inventory = read.value;
  const readError = read.loading || read.error === null ? null : userErrorText(read.error);
  const reveal = useMutationState();

  const files = inventory?.files ?? [];
  const fold = useFold(files);
  const visible = fold.shown;
  return (
    <Section
      ref={ref}
      label="Files Arden doesn’t manage"
      meta={
        inventory === undefined
          ? undefined
          : `${files.length} ${files.length === 1 ? "file" : "files"}`
      }
      fold={{ open: open, onOpenChange: onOpenChange }}
    >
      {readError !== null && (
        <SettingsError
          title="Couldn’t list the files"
          message={readError}
          onRetry={() => void read.refresh()}
        />
      )}
      {reveal.error !== null && (
        <SettingsError title="Couldn’t show the file" message={reveal.error} />
      )}
      {inventory === undefined && readError === null && (
        <SettingsRows>
          {[0, 1, 2].map((index) => (
            <SettingsDataRow
              key={index}
              columns="file"
              title={<SettingsSkeleton width={160} />}
              sub={<SettingsSkeleton width={280} />}
              cell={<SettingsSkeleton width={48} />}
            />
          ))}
        </SettingsRows>
      )}
      {inventory !== undefined && files.length === 0 && <SettingsEmpty title="No other files" />}
      {visible.length > 0 && (
        <SettingsRows>
          {visible.map((file) => (
            <SettingsDataRow
              key={file.id}
              columns="file"
              title={file.name}
              sub={`${file.memberCount > 1 ? `${file.memberCount} related files. ` : ""}${file.management.reason}`}
              cell={formatBytes(file.sizeBytes)}
              end={
                <Button
                  size="sm"
                  variant="quiet"
                  disabled={reveal.busy}
                  onClick={() =>
                    void reveal.run(async () => {
                      if (!(await revealLocalPath(file.path)))
                        throw new Error("Finder couldn’t show it. It may have moved.");
                    })
                  }
                >
                  Show in Finder
                </Button>
              }
            />
          ))}
          {fold.hidden > 0 && <MoreRow hidden={fold.hidden} onShow={fold.unfold} />}
        </SettingsRows>
      )}
    </Section>
  );
}
