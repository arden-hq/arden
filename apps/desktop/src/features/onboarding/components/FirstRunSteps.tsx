import { useId, useRef, useState, type ReactNode } from "react";
import type { ChatApprovalMode } from "@arden-hq/protocol/chat";
import type { ChatEndpointService, ChatModelEndpoint } from "@arden-hq/protocol/model-endpoints";
import { DECISION_WORD } from "@arden-hq/protocol/permissions";
import { countOf } from "@arden-hq/std/count";
import { AnimatePresence, motion, useIsPresent, useReducedMotionConfig } from "motion/react";
import { addModelServerApi, replaceModelServerApi } from "@/api/modelEndpoints";
import { RELAY_SETTING, updateRelaySettingsApi, type RelayStatus } from "@/api/relay";
import { BrandMark } from "@/components/brand/BrandMark";
import { Check, ChevronLeft, Plus, RotateCcw } from "@/components/icons";
import { Text } from "@/components/layout/Text";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { BareButton, Button } from "@/components/ui/Button";
import { InlineError } from "@/components/ui/InlineError";
import { Input } from "@/components/ui/Input";
import { Kbd } from "@/components/ui/Kbd";
import { ROW_LIST_HAIRLINES } from "@/components/ui/ListRow";
import { Swatches, type SwatchOption } from "@/components/ui/Swatches";
import { SwitchControl } from "@/components/ui/SwitchControl";
import { createTabs } from "@/components/ui/Tabs";
import { APPROVAL_MODES, approvalModeOf } from "@/domain/approval/approvalModes";
import { CHECK_WORDS_TONE, hostOf, type CheckWords } from "@/lib/models/endpointCheck";
import { startAndOpenGoogleOAuth } from "@/actions/googleSetup";
import { isServerOfPreset, startPresetOAuth } from "@/actions/mcpSetup";
import {
  isAutoDiscoverApi,
  isHostedService,
  openServerForm,
  readServerForm,
  serverFormWords,
  serverHealth,
  type ServerForm
} from "@/lib/models/modelServers";
import { codexHint, type useCodexAccount } from "@/hooks/useCodexAccount";
import { useDefaultApprovalMode } from "@/hooks/useDefaultApprovalMode";
import { useMutationState } from "@/hooks/useMutationState";
import { appBridge, quickCaptureBridge } from "@/lib/desktop/bridge";
import type { SystemPermissionId, SystemPermissionSnapshot } from "@/lib/desktop/systemPermissions";
import { formatAccelerator } from "@/lib/format/accelerator";
import { userErrorText } from "@/lib/format/userErrorText";
import { SPRING_DISCLOSURE } from "@/lib/motion/tokens";
import { useOnMount } from "@/lib/react/useOnMount";
import { ICON } from "@/lib/theme/icons";
import { ACCENT_PALETTES } from "@/lib/theme/palettes";
import {
  DEFAULT_PREFS,
  useStore,
  type CornerProfile,
  type NotificationLevel,
  type ThemeChoice
} from "@/stores";
import { ASIDE_CHORD, ASIDE_CHORD_LABEL, type AsideChord } from "@/stores/pref-types";
import {
  isOnboardingConnectionAdded,
  ONBOARDING_CONNECTIONS,
  ONBOARDING_PERMISSIONS,
  SERVICE_CARD_BY_ID,
  SERVICE_CARDS,
  type OnboardingConnectionsData,
  type OnboardingConnectionTarget
} from "./firstRunCatalog";
import {
  ASSISTANT_BUBBLE,
  INSTANT,
  STEP_ENTER,
  STEP_EXIT,
  STEP_TRAVEL,
  USER_BUBBLE
} from "./FirstRunLook";
import { OpenAIMark } from "./ProviderMarks";

const APPROVAL_OPTIONS: ReadonlyArray<{
  readonly value: ChatApprovalMode;
  readonly label: string;
}> = APPROVAL_MODES.map(({ key, label }) => ({
  value: key,
  label
}));

const ASIDE_CHORD_OPTIONS: ReadonlyArray<{
  readonly value: AsideChord;
  readonly label: string;
}> = Object.values(ASIDE_CHORD).map((value) => ({
  value,
  label: ASIDE_CHORD_LABEL[value]
}));

const THEME_OPTIONS: ReadonlyArray<{ readonly value: ThemeChoice; readonly label: string }> = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" }
];

const CORNER_OPTIONS: ReadonlyArray<{ readonly value: CornerProfile; readonly label: string }> = [
  { value: "round", label: "Round" },
  { value: "square", label: "Soft square" }
];

const NOTIFICATION_OPTIONS: ReadonlyArray<{
  readonly value: NotificationLevel;
  readonly label: string;
}> = [
  { value: "off", label: "Off" },
  { value: "needs_you", label: "Needs you" },
  { value: "everything", label: "Everything" }
];

const ACCENT_SWATCHES: readonly SwatchOption<string>[] = ACCENT_PALETTES.map((palette) => ({
  value: palette.id,
  name: palette.name,
  fill: palette.light.accent
}));

const GROUP_CARD_CLASS = `${ROW_LIST_HAIRLINES} rounded-card bg-[var(--group-fill)] shadow-[inset_0_0_0_var(--border-width)_var(--line)] px-1.5`;

const ChoiceTabs = createTabs<string>();

function SettingsSegmented<T extends string>({
  options,
  value,
  onChange,
  label,
  size = "sm",
  fill
}: {
  readonly options: ReadonlyArray<{ readonly value: T; readonly label: string }>;
  readonly value: T;
  readonly onChange: (value: T) => void;
  readonly label?: string;
  readonly size?: "sm" | "md";
  readonly fill?: boolean;
}): React.JSX.Element {
  return (
    <ChoiceTabs.Tabs
      variant="segmented"
      size={size}
      {...(fill !== undefined ? { fill } : {})}
      {...(label !== undefined ? { label } : {})}
      value={value}
      options={options}
      onChange={(next) => {
        const match = options.find((option) => option.value === next);
        if (match !== undefined) onChange(match.value);
      }}
    />
  );
}

function CheckLine({ words }: { readonly words: CheckWords | undefined }): React.JSX.Element {
  let text: ReactNode = " ";
  if (words !== undefined && words.text !== "") {
    if (words.tone === CHECK_WORDS_TONE.hinted) text = words.text;
    else if (words.tone === CHECK_WORDS_TONE.running)
      text = <span className="dp-running-text">{words.text}</span>;
    else
      text = (
        <Text as="span" size="label" tone="bad">
          {words.text}
        </Text>
      );
  }
  return (
    <Text as="div" size="label" tone="muted" fill>
      <BlurSwap swapKey={words === undefined ? "" : `${words.tone}${words.text}`}>{text}</BlurSwap>
    </Text>
  );
}

function useReduced(): boolean {
  return useReducedMotionConfig() ?? false;
}

const SUB_VARIANTS = {
  enter: ({ dir, reduced }: { readonly dir: 1 | -1; readonly reduced: boolean }) => ({
    opacity: 0,
    x: reduced ? 0 : STEP_TRAVEL * dir
  }),
  center: ({ reduced }: { readonly dir: 1 | -1; readonly reduced: boolean }) => ({
    opacity: 1,
    x: 0,
    transition: reduced ? INSTANT : STEP_ENTER
  }),
  exit: ({ dir, reduced }: { readonly dir: 1 | -1; readonly reduced: boolean }) => ({
    opacity: 0,
    x: reduced ? 0 : -STEP_TRAVEL * dir,
    transition: reduced ? INSTANT : STEP_EXIT
  })
};

function SubSlide({
  dir,
  className,
  children
}: {
  readonly dir: 1 | -1;
  readonly className?: string;
  readonly children: ReactNode;
}): React.JSX.Element {
  const reduced = useReduced();
  const present = useIsPresent();
  return (
    <motion.div
      custom={{ dir, reduced }}
      variants={SUB_VARIANTS}
      initial="enter"
      animate="center"
      exit="exit"
      inert={!present}
      className={`${className ?? ""} ${present ? "" : "pointer-events-none"}`}
    >
      {children}
    </motion.div>
  );
}

function ServerConfigForm({
  service,
  saved,
  onBack,
  onSavingChange,
  onSaved
}: {
  readonly service: ChatEndpointService;
  readonly saved: ChatModelEndpoint | undefined;
  readonly onBack: () => void;
  readonly onSavingChange: (saving: boolean) => void;
  readonly onSaved: () => void;
}): React.JSX.Element {
  const reduced = useReduced();
  const formId = useId();
  const [form, setForm] = useState<ServerForm>(() => openServerForm(saved, service));
  const [modelsOpen, setModelsOpen] = useState(
    () => service === "openrouter" || service === "custom" || (saved?.models.length ?? 0) > 0
  );
  const latestAsk = useRef(0);
  const meta = SERVICE_CARD_BY_ID[service];
  const { Mark } = meta;
  const hosted = isHostedService(service);
  const autoModels = isAutoDiscoverApi(service);
  const read = readServerForm(form, saved);
  const checking = form.check.kind === "checking";

  useOnMount(() => () => {
    latestAsk.current += 1;
    onSavingChange(false);
  });

  const edit = (patch: Partial<Omit<ServerForm, "check">>) => {
    if (checking) return;
    latestAsk.current += 1;
    setForm({ ...form, ...patch, check: { kind: "idle" } });
  };

  const submit = () => {
    if (read.kind !== "draft" || checking) return;
    const { draft } = read;
    const ask = ++latestAsk.current;
    const typed = form;
    onSavingChange(true);
    setForm({ ...typed, check: { kind: "checking" } });
    const answer = (next: ServerForm["check"]) => {
      if (latestAsk.current === ask) {
        onSavingChange(false);
        setForm({ ...typed, check: next });
      }
    };
    const request =
      saved === undefined ? addModelServerApi(draft) : replaceModelServerApi(saved.id, draft);
    request.then(
      (result) => {
        if (result.result === "saved") {
          if (latestAsk.current === ask) {
            onSavingChange(false);
            onSaved();
          }
          return;
        }
        answer({ kind: "failed", failure: result, host: hostOf(draft.baseUrl) });
      },
      (cause: unknown) => answer({ kind: "error", message: userErrorText(cause) })
    );
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <Button
          variant="ghost"
          size="sm"
          leadingIcon={ChevronLeft}
          disabled={checking}
          className="-ml-2"
          onClick={onBack}
        >
          All providers
        </Button>
        <div className="inline-flex items-center gap-2 text-label font-medium text-ink">
          <span className="inline-flex size-4 items-center justify-center text-ink-soft">
            <Mark />
          </span>
          {meta.label}
        </div>
      </div>

      <form
        id={formId}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
        className="rounded-card bg-[var(--group-fill)] shadow-[inset_0_0_0_var(--border-width)_var(--line)] p-4 flex flex-col gap-3"
      >
        {!hosted && (
          <Input
            label="Server address"
            type="text"
            value={form.address}
            placeholder={meta.placeholder}
            autoFocus
            spellCheck={false}
            autoComplete="off"
            disabled={checking}
            onChange={(event) => edit({ address: event.currentTarget.value })}
            className="h-9.5 font-mono text-label"
          />
        )}

        {service !== "llama.cpp" && (
          <Input
            label={service === "custom" ? "API key (optional)" : "API key"}
            type="password"
            value={form.key}
            placeholder={hosted ? meta.placeholder : "sk-…"}
            autoFocus={hosted}
            spellCheck={false}
            autoComplete="off"
            disabled={checking}
            onChange={(event) => edit({ key: event.currentTarget.value })}
            className="h-9.5 font-mono text-label"
          />
        )}

        {service !== "llama.cpp" &&
          (!modelsOpen ? (
            <Button
              variant="ghost"
              size="xs"
              textRole="add"
              leadingIcon={Plus}
              disabled={checking}
              className="self-start text-muted hover:text-ink"
              onClick={() => setModelsOpen(true)}
            >
              Custom models
            </Button>
          ) : (
            <motion.div
              initial={reduced ? false : { opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              transition={reduced ? INSTANT : SPRING_DISCLOSURE}
            >
              <Input
                label="Models"
                value={form.models}
                placeholder={
                  autoModels ? "Optional, separated by commas" : "Model names, separated by commas"
                }
                spellCheck={false}
                disabled={checking}
                onChange={(event) => edit({ models: event.currentTarget.value })}
                className="h-9.5 text-label"
              />
            </motion.div>
          ))}

        <CheckLine words={serverFormWords(form, saved)} />

        <div className="flex items-center justify-end pt-1">
          <Button
            variant="primary"
            size="md"
            type="submit"
            busy={checking}
            disabled={read.kind !== "draft" || checking}
          >
            {checking ? "Checking…" : "Check and save"}
          </Button>
        </div>
      </form>
    </div>
  );
}

function ChatGptAction({
  codex,
  onCancelled
}: {
  readonly codex: ReturnType<typeof useCodexAccount>;
  readonly onCancelled: (value: boolean) => void;
}): React.JSX.Element {
  const status = codex.status;
  const chatGptConnected = status?.state === "connected";
  const waiting = status?.state === "signing_in" || codex.busy;
  const canReset = status?.state === "unavailable" && status.canReset;

  if (waiting) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-card bg-[var(--group-fill)] shadow-[inset_0_0_0_var(--border-width)_var(--line)] px-3.5 py-2.5">
        <span className="text-label text-muted">Finish signing in in your browser.</span>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            onCancelled(true);
            codex.cancelSignIn();
          }}
        >
          Cancel
        </Button>
      </div>
    );
  }
  if (canReset) {
    return (
      <Button
        variant="primary"
        size="lg"
        className="w-full justify-center"
        onClick={() => void codex.changeConnection()}
      >
        Clear saved login
      </Button>
    );
  }
  return (
    <Button
      variant={chatGptConnected ? "secondary" : "primary"}
      size="lg"
      disabled={status?.state === "unavailable"}
      className="w-full justify-center"
      leadingIcon={<OpenAIMark />}
      onClick={() => {
        onCancelled(false);
        if (chatGptConnected) void codex.changeConnection();
        else void codex.signIn();
      }}
    >
      {chatGptConnected ? "Sign out of ChatGPT" : "Sign in with ChatGPT"}
    </Button>
  );
}

export function ModelStep({
  codex,
  servers,
  editingService,
  onPickService,
  onCancelEdit,
  onSavingChange,
  onSavedServer
}: {
  readonly codex: ReturnType<typeof useCodexAccount>;
  readonly servers: ReadonlyArray<ChatModelEndpoint>;
  readonly editingService: ChatEndpointService | null;
  readonly onPickService: (service: ChatEndpointService) => void;
  readonly onCancelEdit: () => void;
  readonly onSavingChange: (saving: boolean) => void;
  readonly onSavedServer: () => void;
}): React.JSX.Element {
  const reduced = useReduced();
  const [cancelled, setCancelled] = useState(false);
  const dir: 1 | -1 = editingService === null ? -1 : 1;
  const status = codex.status;
  const chatGptConnected = status?.state === "connected";
  const waiting = status?.state === "signing_in" || codex.busy;
  const problem = !chatGptConnected && !waiting && !cancelled ? status?.message : undefined;
  const workingServer = servers.find((server) => serverHealth(server) === "works");
  const editingSaved =
    editingService === null || editingService === "custom"
      ? undefined
      : servers.find((server) => server.service === editingService);

  return (
    <AnimatePresence mode="wait" initial={false} custom={{ dir, reduced }}>
      {editingService === null ? (
        <SubSlide key="pick" dir={dir} className="flex flex-col gap-3.5">
          {chatGptConnected && (
            <div className="flex items-center justify-between gap-3 rounded-card bg-[var(--success-bg)] shadow-[inset_0_0_0_var(--border-width)_var(--success-line)] px-3.5 py-2.5">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="grid size-5 shrink-0 place-items-center rounded-full bg-[var(--success)] text-white">
                  <Check size={ICON.XS} />
                </span>
                <div className="min-w-0 truncate text-label font-medium text-ink">
                  ChatGPT
                  <span className="ml-2 font-normal text-muted">{codexHint(status)}</span>
                </div>
              </div>
              <span className="text-metadata font-medium text-ok">Saved</span>
            </div>
          )}

          {!chatGptConnected && workingServer !== undefined && (
            <div className="flex items-center justify-between gap-3 rounded-card bg-[var(--success-bg)] shadow-[inset_0_0_0_var(--border-width)_var(--success-line)] px-3.5 py-2.5">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="grid size-5 shrink-0 place-items-center rounded-full bg-[var(--success)] text-white">
                  <Check size={ICON.XS} />
                </span>
                <div className="min-w-0 truncate text-label font-medium text-ink">
                  {workingServer.group}
                  <span className="ml-2 font-normal text-muted">
                    {countOf(workingServer.models.length, "model")}
                  </span>
                </div>
              </div>
              <span className="text-metadata font-medium text-ok">Saved</span>
            </div>
          )}

          <ChatGptAction codex={codex} onCancelled={setCancelled} />

          {problem !== undefined && <InlineError>{problem}</InlineError>}

          <div className="flex items-center gap-3 text-metadata text-muted">
            <span className="h-px flex-1 bg-line" />
            <span>or API key & local server</span>
            <span className="h-px flex-1 bg-line" />
          </div>

          <div className="grid grid-cols-2 gap-2">
            {SERVICE_CARDS.map((card) => {
              const { service, label, note, Mark } = card;
              const active = servers.some(
                (server) => server.service === service && serverHealth(server) === "works"
              );
              return (
                <BareButton
                  key={service}
                  disabled={waiting}
                  onClick={() => onPickService(service)}
                  className={`flex items-center gap-3 rounded-card px-3 py-2.5 text-left transition-colors duration-[var(--motion-snap)] ${
                    active
                      ? "bg-[var(--success-bg)] shadow-[inset_0_0_0_var(--border-width)_var(--success-line)]"
                      : "bg-[var(--group-fill)] shadow-[inset_0_0_0_var(--border-width)_var(--line)] hover:bg-[var(--state-hover-bg)]"
                  }`}
                >
                  <span className="grid size-7 shrink-0 place-items-center rounded-control bg-[var(--well)] text-ink-soft">
                    <Mark />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-label font-medium text-ink">{label}</span>
                      {active && <Check size={ICON.XS} className="shrink-0 text-ok" />}
                    </div>
                    <div className="truncate text-metadata text-muted">{note}</div>
                  </div>
                </BareButton>
              );
            })}
          </div>
        </SubSlide>
      ) : (
        <SubSlide key={`config-${editingService}`} dir={dir}>
          <ServerConfigForm
            service={editingService}
            saved={editingSaved}
            onBack={onCancelEdit}
            onSavingChange={onSavingChange}
            onSaved={onSavedServer}
          />
        </SubSlide>
      )}
    </AnimatePresence>
  );
}

export function MacStep({
  openAtLogin,
  relayStatus,
  onOpenAtLoginChange,
  onRelayStatusChange
}: {
  readonly openAtLogin: boolean | undefined;
  readonly relayStatus: RelayStatus | undefined;
  readonly onOpenAtLoginChange: (next: boolean) => void;
  readonly onRelayStatusChange: (next: RelayStatus) => void;
}): React.JSX.Element {
  const asideChord = useStore((s) => s.prefs.asideChord);
  const quickCaptureShortcut = useStore((s) => s.prefs.quickCaptureShortcut);
  const setPref = useStore((s) => s.setPref);
  const { busy: relayBusy, run: runRelay } = useMutationState();
  const [shortcutBusy, setShortcutBusy] = useState(false);
  const [shortcutConflict, setShortcutConflict] = useState(false);

  const toggleLogin = (next: boolean) => {
    onOpenAtLoginChange(next);
    void appBridge()
      .setOpenAtLogin(next)
      .then(onOpenAtLoginChange, () => onOpenAtLoginChange(!next));
  };

  const toggleKeepAwake = (next: boolean) => {
    void runRelay(async () => {
      const updated = await updateRelaySettingsApi({
        setting: RELAY_SETTING.keep_awake,
        keep_awake: next
      });
      onRelayStatusChange(updated);
    });
  };

  const quickEnabled = quickCaptureShortcut !== "";
  const toggleQuickCapture = (next: boolean) => {
    if (shortcutBusy) return;
    const target = next ? DEFAULT_PREFS.quickCaptureShortcut : "";
    setShortcutBusy(true);
    setShortcutConflict(false);
    void quickCaptureBridge()
      .setShortcut(target)
      .then((ok) => {
        if (ok) {
          setPref("quickCaptureShortcut", target);
          return;
        }
        if (next) setShortcutConflict(true);
      })
      .catch(() => {
        if (next) setShortcutConflict(true);
      })
      .finally(() => setShortcutBusy(false));
  };

  const displayedShortcut = formatAccelerator(
    quickEnabled ? quickCaptureShortcut : DEFAULT_PREFS.quickCaptureShortcut
  );

  return (
    <div className="flex flex-col gap-4">
      <div className={GROUP_CARD_CLASS}>
        <div className="flex items-center justify-between gap-3 px-3 py-3">
          <div className="min-w-0">
            <div className="text-label font-medium text-ink">Open Arden at login</div>
            <div className="text-metadata text-muted">Start Arden when you sign in</div>
          </div>
          <SwitchControl
            checked={openAtLogin ?? false}
            disabled={openAtLogin === undefined}
            aria-label="Open Arden at login"
            onChange={toggleLogin}
          />
        </div>

        <div className="flex items-center justify-between gap-3 px-3 py-3">
          <div className="min-w-0">
            <div className="text-label font-medium text-ink">Keep awake while working</div>
            <div className="text-metadata text-muted">Prevent sleep during active runs</div>
          </div>
          <SwitchControl
            checked={relayStatus?.keep_awake ?? true}
            disabled={relayStatus === undefined || relayBusy}
            aria-label="Keep awake while working"
            onChange={toggleKeepAwake}
          />
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="px-1 text-metadata font-medium text-muted">Global shortcuts</span>
        <div className={GROUP_CARD_CLASS}>
          <div className="flex items-center justify-between gap-3 px-3 py-3">
            <div className="min-w-0">
              <div className="text-label font-medium text-ink">Aside</div>
              <div className="text-metadata text-muted">Floating assistant from anywhere</div>
            </div>
            <SettingsSegmented
              label="Aside shortcut"
              value={asideChord}
              options={ASIDE_CHORD_OPTIONS}
              onChange={(next) => setPref("asideChord", next)}
            />
          </div>

          <div className="flex items-center justify-between gap-3 px-3 py-3">
            <div className="min-w-0">
              <div className="text-label font-medium text-ink">Quick capture</div>
              <div className="text-metadata text-muted">
                {shortcutConflict
                  ? "Shortcut is already used by another app"
                  : "Save a quick note anywhere"}
              </div>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <Kbd keys={displayedShortcut} aria-label={displayedShortcut} />
              <SwitchControl
                checked={quickEnabled}
                disabled={shortcutBusy}
                aria-label="Quick capture shortcut"
                onChange={toggleQuickCapture}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

type PermissionButtonMeta = {
  readonly variant: "primary" | "quiet" | "secondary";
  readonly icon: typeof RotateCcw | typeof Check | undefined;
  readonly label: string;
};

function permissionButtonMeta(allowed: boolean, needsRestart: boolean): PermissionButtonMeta {
  if (needsRestart) return { variant: "primary", icon: RotateCcw, label: "Restart Arden" };
  if (allowed) return { variant: "quiet", icon: Check, label: DECISION_WORD.allowed };
  return { variant: "secondary", icon: undefined, label: "Allow…" };
}

export function PermissionsStep({
  snapshot,
  busy,
  onGuide,
  onRestart
}: {
  readonly snapshot: SystemPermissionSnapshot | undefined;
  readonly busy: boolean;
  readonly onGuide: (id: SystemPermissionId) => void;
  readonly onRestart: () => void;
}): React.JSX.Element {
  const { mode, setMode } = useDefaultApprovalMode();
  const currentMode = mode ?? "safe";
  const modeMeta = approvalModeOf(currentMode);

  const statusOf = (id: SystemPermissionId) =>
    snapshot?.permissions.find((item) => item.id === id)?.status;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <span className="px-1 text-metadata font-medium text-muted">When no rule fits</span>
        <SettingsSegmented
          label="When no rule fits"
          fill
          size="md"
          value={currentMode}
          options={APPROVAL_OPTIONS}
          onChange={setMode}
        />
        <span className="px-1 text-metadata text-muted">{modeMeta.detail}</span>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="px-1 text-metadata font-medium text-muted">On this Mac</span>
        <div className={GROUP_CARD_CLASS}>
          {ONBOARDING_PERMISSIONS.map((perm) => {
            const status = statusOf(perm.id);
            const allowed = status === "granted";
            const needsRestart =
              status === "denied" &&
              perm.reopenId !== undefined &&
              (snapshot?.reopen.includes(perm.reopenId) ?? false);
            const detailText = needsRestart
              ? "Applies after Arden restarts — you’ll return to this step"
              : perm.detail;
            const button = permissionButtonMeta(allowed, needsRestart);

            return (
              <div key={perm.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                <div className="min-w-0">
                  <div className="text-label font-medium text-ink">{perm.label}</div>
                  <div className="text-metadata text-muted">{detailText}</div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {needsRestart && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy || snapshot === undefined}
                      onClick={() => onGuide(perm.id)}
                    >
                      Settings
                    </Button>
                  )}
                  <span className="inline-grid min-w-[var(--row-action-width)] shrink-0">
                    <Button
                      size="sm"
                      steady="compact"
                      disabled={busy || snapshot === undefined}
                      variant={button.variant}
                      leadingIcon={button.icon}
                      aria-pressed={allowed}
                      className={
                        allowed
                          ? "w-full bg-[var(--success-bg)] text-ok shadow-[inset_0_0_0_1px_var(--success-line)]"
                          : "w-full"
                      }
                      onClick={() => {
                        if (needsRestart) onRestart();
                        else onGuide(perm.id);
                      }}
                    >
                      {button.label}
                    </Button>
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function ConnectionsStep({
  data,
  onPendingOAuth,
  onRefresh
}: {
  readonly data: OnboardingConnectionsData | undefined;
  readonly onPendingOAuth: () => void;
  readonly onRefresh: () => Promise<void>;
}): React.JSX.Element {
  const { isBusy, error, runAs } = useMutationState<string>();
  const googleConfigured = data?.google?.oauth_configured ?? false;

  const connect = (item: OnboardingConnectionTarget) => {
    onPendingOAuth();
    if (item.kind === "google") {
      void runAs(item.id, async () => {
        await startAndOpenGoogleOAuth(item.id);
        await onRefresh();
      });
      return;
    }
    const preset = data?.presets?.find((entry) => entry.id === item.id);
    if (preset === undefined) return;
    const presetServers = (data?.servers ?? []).filter((server) =>
      isServerOfPreset(server, preset.id)
    );
    void runAs(item.id, () =>
      startPresetOAuth(
        preset.id,
        item.id === "github" ? [] : presetServers,
        `${item.label} did not install. Try connecting again.`,
        onRefresh
      )
    );
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-2.5">
        {ONBOARDING_CONNECTIONS.map((item) => {
          const added = isOnboardingConnectionAdded(item, data);
          const pending = isBusy(item.id);
          const unavailable =
            data === undefined ||
            (item.kind === "google"
              ? !googleConfigured
              : !(data.presets?.some((preset) => preset.id === item.id) ?? false));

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
                disabled={added || unavailable}
                variant={added ? "quiet" : "secondary"}
                leadingIcon={added ? Check : undefined}
                aria-label={added ? `${item.label} added` : `Connect ${item.label}`}
                aria-pressed={added}
                className={
                  added
                    ? "shrink-0 bg-[var(--paper)] text-ok shadow-[inset_0_0_0_1px_var(--success-line)]"
                    : "shrink-0"
                }
                onClick={() => connect(item)}
              >
                {added ? "Added" : "Connect"}
              </Button>
            </div>
          );
        })}
      </div>
      {error !== null && <InlineError>{error}</InlineError>}
    </div>
  );
}

export function AppearanceStep(): React.JSX.Element {
  const theme = useStore((s) => s.prefs.theme);
  const accent = useStore((s) => s.prefs.accent);
  const cornerProfile = useStore((s) => s.prefs.cornerProfile);
  const notificationLevel = useStore((s) => s.prefs.notificationLevel);
  const setPref = useStore((s) => s.setPref);

  return (
    <div className="flex flex-col gap-3.5">
      <div className={GROUP_CARD_CLASS}>
        <div className="flex items-center justify-between gap-3 px-3 py-2.5">
          <span className="text-label font-medium text-ink">Theme</span>
          <SettingsSegmented
            label="Theme"
            value={theme}
            options={THEME_OPTIONS}
            onChange={(next) => setPref("theme", next)}
          />
        </div>

        <div className="flex items-center justify-between gap-3 px-3 py-3">
          <span className="text-label font-medium text-ink">Accent</span>
          <Swatches
            size="compact"
            label="Accent palette"
            value={accent}
            options={ACCENT_SWATCHES}
            onChange={(next) => setPref("accent", next)}
          />
        </div>

        <div className="flex items-center justify-between gap-3 px-3 py-2.5">
          <span className="text-label font-medium text-ink">Corners</span>
          <SettingsSegmented
            label="Corner shape"
            value={cornerProfile}
            options={CORNER_OPTIONS}
            onChange={(next) => setPref("cornerProfile", next)}
          />
        </div>

        <div className="flex items-center justify-between gap-3 px-3 py-2.5">
          <span className="text-label font-medium text-ink">Notifications</span>
          <SettingsSegmented
            label="Notifications"
            value={notificationLevel}
            options={NOTIFICATION_OPTIONS}
            onChange={(next) => setPref("notificationLevel", next)}
          />
        </div>
      </div>

      <div className="flex items-center justify-between gap-3 pt-1" aria-hidden="true" inert>
        <div className="flex items-center gap-2 min-w-0">
          <span className="px-3 py-1.5 text-metadata text-ink" style={USER_BUBBLE}>
            Summarize my morning
          </span>
          <span className="px-3 py-1.5 text-metadata text-ink-soft" style={ASSISTANT_BUBBLE}>
            3 events and 2 drafts waiting.
          </span>
        </div>
        <span className="inline-flex h-5 w-9 shrink-0 items-center justify-end rounded-full bg-accent p-0.5">
          <span className="size-4 rounded-full bg-[var(--on-accent)] shadow-xs" />
        </span>
      </div>
    </div>
  );
}
