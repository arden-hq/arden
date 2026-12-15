import {
  APPLE_APP,
  APPLE_APPS_STATUS,
  type AppleApp,
  type AppleAppMode,
  type AppleAppsStateWire
} from "@arden-hq/protocol/apple-apps";
import { startAndOpenGoogleOAuth } from "@/actions/googleSetup";
import { isServerOfPreset, startPresetOAuth } from "@/actions/mcpSetup";
import { buildAppleAppModeUpdate, updateAppleAppModes } from "@/api/appleApps";
import { invalidateEventCatalog } from "@/api/eventCatalog";
import { BrandMark } from "@/components/brand/BrandMark";
import {
  CalendarDays,
  Check,
  CheckList,
  MessageCircle,
  Notebook01,
  UserAdd01,
  type ArdenIcon
} from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { InlineError } from "@/components/ui/InlineError";
import { useMutationState } from "@/hooks/useMutationState";
import { ICON } from "@/lib/theme/icons";
import {
  appleAppNeedsFullDiskAccess,
  isDynamicOAuthPreset,
  isGoogleServiceConnected,
  isMcpTargetConnected,
  ONBOARDING_APPLE_APPS,
  ONBOARDING_GOOGLE_SERVICES,
  ONBOARDING_MCP_CONNECTIONS,
  onboardingAppleModeOptions,
  type OnboardingConnectionsData,
  type OnboardingGoogleTarget,
  type OnboardingMcpTarget
} from "./firstRunCatalog";
import { GROUP_CARD_CLASS, SettingsSegmented } from "./FirstRunSteps";

const APPLE_APP_ICONS: Record<AppleApp, ArdenIcon> = {
  [APPLE_APP.calendar]: CalendarDays,
  [APPLE_APP.reminders]: CheckList,
  [APPLE_APP.contacts]: UserAdd01,
  [APPLE_APP.notes]: Notebook01,
  [APPLE_APP.messages]: MessageCircle
};

function SectionRetryError({
  message,
  loading,
  onRetry
}: {
  readonly message: string;
  readonly loading: boolean;
  readonly onRetry: () => void;
}): React.JSX.Element {
  return (
    <div className="flex items-center justify-between gap-3 rounded-card bg-[var(--group-fill)] shadow-[inset_0_0_0_var(--border-width)_var(--line)] px-3.5 py-2.5">
      <InlineError>{message}</InlineError>
      <Button size="sm" variant="secondary" disabled={loading} onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}

export function ConnectionsStep({
  data,
  loading,
  onPendingOAuth,
  onAppleAppUpdated,
  onRefresh
}: {
  readonly data: OnboardingConnectionsData | undefined;
  readonly loading: boolean;
  readonly onPendingOAuth: () => void;
  readonly onAppleAppUpdated: (app: AppleApp, next: AppleAppsStateWire) => void;
  readonly onRefresh: () => Promise<void>;
}): React.JSX.Element {
  const { isBusy, error, runAs } = useMutationState<string>();
  const appleReady =
    data?.apple !== undefined && data.apple.status.kind === APPLE_APPS_STATUS.ready;
  const mcpReady =
    data !== undefined &&
    data.mcpError === undefined &&
    data.presets !== undefined &&
    data.servers !== undefined;
  const dynamicTargets = mcpReady
    ? ONBOARDING_MCP_CONNECTIONS.filter((item) =>
        isDynamicOAuthPreset(data.presets?.find((preset) => preset.id === item.id))
      )
    : [];

  const changeAppleMode = (app: AppleApp, mode: AppleAppMode) => {
    void runAs(`apple:${app}`, async () => {
      const next = await updateAppleAppModes(buildAppleAppModeUpdate(app, mode));
      onAppleAppUpdated(app, next);
      void invalidateEventCatalog();
    });
  };

  const connectGoogle = (item: OnboardingGoogleTarget) => {
    onPendingOAuth();
    void runAs(`google:${item.id}`, async () => {
      await startAndOpenGoogleOAuth(item.id);
      await onRefresh();
    });
  };

  const connectMcp = (item: OnboardingMcpTarget) => {
    if (!mcpReady || data.servers === undefined) return;
    const preset = data.presets?.find((entry) => entry.id === item.id);
    if (!isDynamicOAuthPreset(preset)) return;
    onPendingOAuth();
    const presetServers = data.servers.filter((server) => isServerOfPreset(server, item.id));
    void runAs(`mcp:${item.id}`, () =>
      startPresetOAuth(
        item.id,
        presetServers,
        `${item.label} did not install. Try connecting again.`,
        onRefresh
      )
    );
  };

  return (
    <div className="flex flex-col gap-4 pb-2">
      {(appleReady || data?.appleError !== undefined) && (
        <div className="flex flex-col gap-1.5">
          <span className="px-1 text-metadata font-medium text-muted">Apple apps</span>
          {data?.appleError !== undefined ? (
            <SectionRetryError
              message={data.appleError}
              loading={loading}
              onRetry={() => void onRefresh()}
            />
          ) : (
            data?.apple !== undefined && (
              <div className={GROUP_CARD_CLASS}>
                {ONBOARDING_APPLE_APPS.map((item) => {
                  const Icon = APPLE_APP_ICONS[item.id];
                  const mode = data.apple?.modes[item.id] ?? "off";
                  const missingFda = appleAppNeedsFullDiskAccess(item.id, data.apple);
                  const detail = missingFda
                    ? "Turn on Full Disk Access in Access & Mac"
                    : item.detail;
                  return (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-3 px-3 py-2.5"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="grid size-6 shrink-0 place-items-center rounded-control bg-[var(--well)] text-ink-soft">
                          <Icon size={ICON.SM} aria-hidden />
                        </span>
                        <div className="min-w-0">
                          <div className="truncate text-label font-medium text-ink">
                            {item.label}
                          </div>
                          <div
                            className={`truncate text-metadata ${
                              missingFda ? "text-warn" : "text-muted"
                            }`}
                          >
                            {detail}
                          </div>
                        </div>
                      </div>
                      <SettingsSegmented
                        label={item.label}
                        value={mode}
                        options={onboardingAppleModeOptions(item.id)}
                        onChange={(next) => {
                          if (!isBusy(`apple:${item.id}`)) changeAppleMode(item.id, next);
                        }}
                      />
                    </div>
                  );
                })}
              </div>
            )
          )}
        </div>
      )}

      {(dynamicTargets.length > 0 || data?.mcpError !== undefined) && (
        <div className="flex flex-col gap-1.5">
          <span className="px-1 text-metadata font-medium text-muted">One-click sign-in</span>
          {data?.mcpError !== undefined ? (
            <SectionRetryError
              message={data.mcpError}
              loading={loading}
              onRetry={() => void onRefresh()}
            />
          ) : (
            <div className="grid grid-cols-2 gap-2.5">
              {dynamicTargets.map((item) => {
                const added = isMcpTargetConnected(item.id, data);
                const pending = isBusy(`mcp:${item.id}`);
                return (
                  <div
                    key={item.id}
                    className={`flex items-center justify-between gap-2.5 rounded-card px-3.5 py-3 transition-colors duration-[var(--motion-snap)] ${
                      added
                        ? "bg-[var(--success-bg)] shadow-[inset_0_0_0_var(--border-width)_var(--success-line)]"
                        : "bg-[var(--group-fill)] shadow-[inset_0_0_0_var(--border-width)_var(--line)]"
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <BrandMark slug={item.slug} label={item.label} size={ICON.LG} />
                      <div className="min-w-0">
                        <div className="truncate text-label font-medium text-ink">{item.label}</div>
                        <div className="truncate text-metadata text-muted">{item.detail}</div>
                      </div>
                    </div>
                    <Button
                      size="sm"
                      steady="compact"
                      busy={pending}
                      disabled={added}
                      variant={added ? "quiet" : "secondary"}
                      leadingIcon={added ? Check : undefined}
                      aria-label={added ? `${item.label} added` : `Connect ${item.label}`}
                      aria-pressed={added}
                      className={
                        added
                          ? "shrink-0 bg-[var(--paper)] text-ok shadow-[inset_0_0_0_1px_var(--success-line)]"
                          : "shrink-0"
                      }
                      onClick={() => connectMcp(item)}
                    >
                      {added ? "Added" : "Connect"}
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {(data?.google !== undefined || data?.googleError !== undefined) && (
        <div className="flex flex-col gap-1.5">
          <span className="px-1 text-metadata font-medium text-muted">Google</span>
          {data.googleError !== undefined && (
            <SectionRetryError
              message={data.googleError}
              loading={loading}
              onRetry={() => void onRefresh()}
            />
          )}
          {data.googleError === undefined && data.google?.oauth_configured && (
            <div className="grid grid-cols-2 gap-2.5">
              {ONBOARDING_GOOGLE_SERVICES.map((item) => {
                const added = isGoogleServiceConnected(item.id, data);
                const pending = isBusy(`google:${item.id}`);
                return (
                  <div
                    key={item.id}
                    className={`flex items-center justify-between gap-2.5 rounded-card px-3.5 py-3 transition-colors duration-[var(--motion-snap)] ${
                      added
                        ? "bg-[var(--success-bg)] shadow-[inset_0_0_0_var(--border-width)_var(--success-line)]"
                        : "bg-[var(--group-fill)] shadow-[inset_0_0_0_var(--border-width)_var(--line)]"
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <BrandMark slug={item.slug} label={item.label} size={ICON.LG} />
                      <div className="min-w-0">
                        <div className="truncate text-label font-medium text-ink">{item.label}</div>
                        <div className="truncate text-metadata text-muted">{item.detail}</div>
                      </div>
                    </div>
                    <Button
                      size="sm"
                      steady="compact"
                      busy={pending}
                      disabled={added}
                      variant={added ? "quiet" : "secondary"}
                      leadingIcon={added ? Check : undefined}
                      aria-label={added ? `${item.label} added` : `Connect ${item.label}`}
                      aria-pressed={added}
                      className={
                        added
                          ? "shrink-0 bg-[var(--paper)] text-ok shadow-[inset_0_0_0_1px_var(--success-line)]"
                          : "shrink-0"
                      }
                      onClick={() => connectGoogle(item)}
                    >
                      {added ? "Added" : "Connect"}
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
          {data.googleError === undefined && !data.google?.oauth_configured && (
            <div className="flex items-center justify-between gap-3 rounded-card bg-[var(--group-fill)] shadow-[inset_0_0_0_var(--border-width)_var(--line)] px-3.5 py-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <BrandMark slug="gmail" label="Google" size={ICON.LG} />
                <div className="min-w-0">
                  <div className="truncate text-label font-medium text-ink">
                    Gmail, Calendar, and Drive
                  </div>
                  <div className="truncate text-metadata text-muted">
                    Set up with Arden in chat after opening
                  </div>
                </div>
              </div>
              <span className="shrink-0 text-metadata text-muted">In chat</span>
            </div>
          )}
        </div>
      )}

      <p className="m-0 px-1 text-metadata text-muted">
        GitHub, Slack, and more connections are in Settings → Connections.
      </p>

      {error !== null && <InlineError>{error}</InlineError>}
    </div>
  );
}
