import { CardBlock } from "@/components/layout/Layout";
import { useMutationState } from "@/hooks/useMutationState";
import { googleBridge } from "@/lib/desktop/bridge";
import { Button } from "@/components/ui/Button";
import { openAuthorization } from "@/lib/desktop/openAuthorization";
import {
  CLIENT_IMPORT_RECEIPT_STATUS,
  type GoogleClientImportReceipt,
  googleSetupError
} from "@/features/settings/lib/googleSetup";
import { SettingsError } from "./SettingsPage";
import { reportActionFailure } from "@/lib/format/actionFailure";

const setupGuide = "https://developers.google.com/workspace/guides/create-credentials#desktop-app";

export function GoogleClientSetup({
  onConfigured,
  onBusyChange
}: {
  readonly onConfigured: () => Promise<void>;
  readonly onBusyChange?: (busy: boolean) => void;
}): React.JSX.Element {
  const { busy, error, run, fail } = useMutationState();
  const importClient = async (): Promise<void> => {
    onBusyChange?.(true);
    await run(
      async () => {
        const receipt: GoogleClientImportReceipt = await googleBridge().importClient();
        if (receipt.status === CLIENT_IMPORT_RECEIPT_STATUS.failed)
          fail(googleSetupError(receipt.reason));
        if (receipt.status === CLIENT_IMPORT_RECEIPT_STATUS.configured) await onConfigured();
      },
      (error) =>
        `Google setup couldn’t finish. ${reportActionFailure("import Google client", error)}`
    ).finally(() => onBusyChange?.(false));
  };
  return (
    <CardBlock>
      <p>
        Create a Desktop app OAuth client, download its JSON file, then import it here. You’ll sign
        in to Google afterward.
      </p>
      {error !== null && <SettingsError title="Setup needs attention" message={error} />}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="quiet"
          onClick={() => {
            void openAuthorization(setupGuide).catch((error: unknown) =>
              fail(
                `The setup guide couldn’t open. ${reportActionFailure("open Google setup guide", error)}`
              )
            );
          }}
        >
          Open setup guide
        </Button>
        <Button
          size="sm"
          disabled={busy}
          onClick={() => {
            void importClient();
          }}
        >
          {busy ? "Importing…" : "Import client file"}
        </Button>
      </div>
    </CardBlock>
  );
}
