import { SettingsRows } from "@/components/layout/SettingsRows";
import { type IntelligenceSettings } from "@arden-hq/protocol/settings";
import {
  getIntelligenceSettingsApi,
  updateIntelligenceSettingsApi
} from "@/api/intelligenceSettings";
import { Input } from "@/components/ui/Input";
import { useAutosave } from "@/features/settings/lib/useAutosave";
import { useMutationState } from "@/hooks/useMutationState";
import { Button } from "@/components/ui/Button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { CopyButton } from "@/components/ui/CopyButton";
import { useCachedRead } from "@/hooks/useCachedRead";
import { identityBridge } from "@/lib/desktop/bridge";
import { formatPastInWords } from "@/lib/format/format";
import { SettingsError, SettingsSettingRow, SettingsSkeleton } from "./SettingsPage";
import { Stack, Section } from "@/components/layout/Layout";

const readIdentity = async () => (await identityBridge()?.status()) ?? null;

const shortKey = (key: string) => (key.length > 16 ? `${key.slice(0, 8)}…${key.slice(-6)}` : key);

export function IdentityTab() {
  return (
    <>
      <AssistantName />
      <KeySection />
    </>
  );
}

function AssistantName() {
  const settings = useAutosave<IntelligenceSettings>({
    load: getIntelligenceSettingsApi,
    save: (patch) =>
      updateIntelligenceSettingsApi(
        patch.assistantName === undefined
          ? patch
          : { ...patch, assistantName: patch.assistantName.trim() }
      ),
    validate: (draft) =>
      draft.assistantName.trim().length === 0 ? { assistantName: "Give the assistant a name." } : {}
  });
  const draft = settings.draft;
  return (
    <Section label="Assistant">
      <SettingsRows>
        <SettingsSettingRow
          title="Assistant name"
          control={
            draft === null ? (
              <SettingsSkeleton width={220} />
            ) : (
              <Input
                aria-label="Assistant name"
                className="settings-field"
                value={draft.assistantName}
                error={settings.issues.assistantName}
                onChange={(event) => settings.edit({ assistantName: event.target.value })}
              />
            )
          }
        />
      </SettingsRows>
    </Section>
  );
}

function KeySection() {
  const bridge = identityBridge();
  const read = useCachedRead("identity", readIdentity);
  const { busy, error, run: runMutation } = useMutationState();
  const failed = error !== null;
  const identity = read.value;

  const act = async (run: () => Promise<{ publicKey: string; createdAt: string } | null>) => {
    await runMutation(async () => {
      const next = await run();
      read.mutate(() => next);
    });
  };

  return (
    <Section label="Key">
      <Stack gap="md">
        {(failed || (!read.loading && read.error !== null)) && (
          <SettingsError title="Couldn’t change the key" message="Try again in a moment." />
        )}
        {bridge === undefined && (
          <SettingsError title="Not available" message="Restart Arden to use a key." />
        )}
        {bridge !== undefined && identity === undefined && <SettingsSkeleton width={240} />}
        {bridge !== undefined && identity === null && (
          <SettingsRows>
            <SettingsSettingRow
              title="No key"
              control={
                <Button
                  size="sm"
                  variant="primary"
                  disabled={busy}
                  onClick={() => void act(() => bridge.create())}
                >
                  Create key
                </Button>
              }
            />
          </SettingsRows>
        )}
        {bridge !== undefined && identity != null && (
          <SettingsRows>
            <SettingsSettingRow
              title="Public key"
              detail={<span className="font-mono">{shortKey(identity.publicKey)}</span>}
              control={<CopyButton text={identity.publicKey} label="Copy public key" />}
            />
            <SettingsSettingRow
              title="Created"
              detail={formatPastInWords(identity.createdAt)}
              control={
                <ConfirmAction
                  label="Remove key"
                  description="What you send is no longer signed as you."
                  confirmLabel="Remove"
                  tone="danger"
                  busy={busy}
                  disabled={busy}
                  onConfirm={() => void act(() => bridge.remove())}
                >
                  Remove
                </ConfirmAction>
              }
            />
          </SettingsRows>
        )}
      </Stack>
    </Section>
  );
}
