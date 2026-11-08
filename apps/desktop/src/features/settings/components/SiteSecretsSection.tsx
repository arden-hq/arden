import { SettingsRows } from "@/components/layout/SettingsRows";
import { useMutationState } from "@/hooks/useMutationState";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { useCachedRead } from "@/hooks/useCachedRead";
import { browserBridge } from "@/lib/desktop/bridge";
import { formatRelativePastAgo } from "@/lib/format/format";
import { SettingsDataRow, SettingsEmpty, SettingsError, SettingsSkeleton } from "./SettingsPage";
import { quoted } from "@arden-hq/std/count";
import { Stack, Section } from "@/components/layout/Layout";

const readSecrets = (): Promise<SavedSiteSecret[]> => browserBridge().listSiteSecrets();

const secretKey = (secret: SavedSiteSecret) => `${secret.origin} ${secret.name}`;

const siteLabel = (origin: string) => (URL.canParse(origin) ? new URL(origin).host : origin);

export function SiteSecretsSection() {
  const read = useCachedRead("site-secrets", readSecrets);
  const removal = useMutationState();
  const deleteFailed = removal.error !== null;
  const secrets = read.value;
  const readFailed = !read.loading && read.error !== null;

  const remove = async (secret: SavedSiteSecret) => {
    const key = secretKey(secret);
    await removal
      .runAs(key, async () => {
        await browserBridge().deleteSiteSecret({ origin: secret.origin, name: secret.name });
        read.mutate((rows) => rows?.filter((row) => secretKey(row) !== key));
      })
      .finally(() => void read.refresh());
  };

  return (
    <Section
      label="Saved site passwords"
      meta={secrets === undefined ? undefined : `${secrets.length}`}
    >
      <Stack gap="md">
        {readFailed && (
          <SettingsError
            title="Couldn’t list the passwords"
            message="Arden couldn’t read them just now."
            onRetry={() => void read.refresh()}
          />
        )}
        {deleteFailed && (
          <SettingsError title="Couldn’t delete it" message="It’s still saved. Try again." />
        )}
        {secrets === undefined && !readFailed && (
          <SettingsRows>
            <SettingsDataRow
              columns="recipe"
              title={<SettingsSkeleton width={120} />}
              sub={<SettingsSkeleton width={80} />}
            />
          </SettingsRows>
        )}
        {secrets !== undefined && secrets.length === 0 && <SettingsEmpty title="None yet" />}
        {secrets !== undefined && secrets.length > 0 && (
          <SettingsRows>
            {secrets.map((secret) => {
              const key = secretKey(secret);
              const site = siteLabel(secret.origin);
              return (
                <SettingsDataRow
                  key={key}
                  columns="recipe"
                  title={<span title={secret.origin}>{site}</span>}
                  sub={secret.name}
                  cell={
                    secret.savedAt === undefined ? null : (
                      <span className="settings-recipe-where">
                        {`Saved ${formatRelativePastAgo(secret.savedAt)}`}
                      </span>
                    )
                  }
                  end={
                    <ConfirmAction
                      label={`Delete ${quoted(secret.name)}`}
                      description={`Arden can’t sign in to ${site} with it again.`}
                      confirmLabel="Delete"
                      busy={removal.isBusy(key)}
                      disabled={removal.busy}
                      onConfirm={() => void remove(secret)}
                    >
                      Delete
                    </ConfirmAction>
                  }
                />
              );
            })}
          </SettingsRows>
        )}
      </Stack>
    </Section>
  );
}
