import { useId, useState, type ReactNode } from "react";
import type { ChatApprovalMode } from "@arden-hq/protocol/chat";
import { DECISION_WORD } from "@arden-hq/protocol/permissions";
import {
  AnimatePresence,
  motion,
  useAnimationControls,
  useIsPresent,
  useReducedMotionConfig
} from "motion/react";
import { BrandMark } from "@/components/brand/BrandMark";
import { Check, ChevronLeft, Plus, RotateCcw } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Kbd } from "@/components/ui/Kbd";
import { ROW_LIST_HAIRLINES } from "@/components/ui/ListRow";
import { Swatches, type SwatchOption } from "@/components/ui/Swatches";
import { SwitchControl } from "@/components/ui/SwitchControl";
import { APPROVAL_MODES, approvalModeOf } from "@/domain/approval/approvalModes";
import { SettingsSegmented } from "@/features/settings/components/SettingsPage";
import { HOLD, SPRING_DISCLOSURE } from "@/lib/motion/tokens";
import { ICON } from "@/lib/theme/icons";
import { ACCENT_PALETTES } from "@/lib/theme/palettes";
import { ASIDE_CHORD, ASIDE_CHORD_LABEL, type AsideChord } from "@/stores/pref-types";
import type { CornerProfile, NotificationLevel, ThemeChoice } from "@/stores";
import {
  ASSISTANT_BUBBLE,
  INSTANT,
  STEP_ENTER,
  STEP_EXIT,
  STEP_TRAVEL,
  USER_BUBBLE
} from "./onboardingLook";
import {
  CONNECTIONS,
  FIELD_LABEL,
  LISTED,
  MAC_PERMISSIONS,
  MODEL_COUNT,
  OpenAIMark,
  PROVIDERS,
  type ConnectionId,
  type ListedProvider,
  type MacPermissionId,
  type MacPermissionState,
  type ProviderId
} from "./onboardingMarks";

export interface OnboardingDraft {
  readonly savedProvider: ProviderId | null;
  readonly savedModelsCount: number;
  readonly openAtLogin: boolean;
  readonly keepAwake: boolean;
  readonly asideChord: AsideChord;
  readonly quickCapture: boolean;
  readonly approvalMode: ChatApprovalMode;
  readonly permissions: Readonly<Record<MacPermissionId, MacPermissionState>>;
  readonly connections: Readonly<Record<ConnectionId, boolean>>;
  readonly theme: ThemeChoice;
  readonly accent: string;
  readonly cornerProfile: CornerProfile;
  readonly notificationLevel: NotificationLevel;
}

const ASIDE_CHORD_OPTIONS: ReadonlyArray<{
  readonly value: AsideChord;
  readonly label: string;
}> = Object.values(ASIDE_CHORD).map((value) => ({
  value,
  label: ASIDE_CHORD_LABEL[value]
}));

const APPROVAL_OPTIONS: ReadonlyArray<{
  readonly value: ChatApprovalMode;
  readonly label: string;
}> = APPROVAL_MODES.map(({ key, label }) => ({
  value: key,
  label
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
  still,
  className,
  children
}: {
  readonly dir: 1 | -1;
  readonly still: boolean;
  readonly className?: string;
  readonly children: ReactNode;
}): React.JSX.Element {
  const reduced = useReduced();
  const present = useIsPresent();
  return (
    <motion.div
      custom={{ dir, reduced }}
      variants={SUB_VARIANTS}
      initial={still ? false : "enter"}
      animate="center"
      exit="exit"
      inert={!present}
      className={`${className ?? ""} ${present ? "" : "pointer-events-none"}`}
    >
      {children}
    </motion.div>
  );
}

function KeyConfigForm({
  provider,
  checking,
  still,
  onBack,
  onSave
}: {
  readonly provider: ListedProvider;
  readonly checking: boolean;
  readonly still: boolean;
  readonly onBack: () => void;
  readonly onSave: (modelsCount: number) => void;
}): React.JSX.Element {
  const reduced = useReduced();
  const fieldId = useId();
  const [value, setValue] = useState("");
  const [modelsValue, setModelsValue] = useState("");
  const [modelsOpen, setModelsOpen] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const shake = useAnimationControls();
  const entry = PROVIDERS[provider];
  const { Mark } = entry;
  const emptyError = entry.field === "key" ? "Enter your API key" : "Enter a server address";

  const submit = () => {
    if (checking) return;
    if (value.trim() === "") {
      setInvalid(true);
      if (!reduced) {
        void shake.start({
          x: [0, -6, 5, -3, 2, 0],
          transition: { duration: HOLD.acknowledge }
        });
      }
      return;
    }
    const parsed = modelsValue
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
    onSave(parsed.length > 0 ? parsed.length : MODEL_COUNT);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <button
          type="button"
          disabled={checking}
          onClick={onBack}
          className="inline-flex items-center gap-1 -ml-2 rounded-control px-2 py-1 text-metadata font-medium text-ink-soft transition-colors hover:bg-[var(--state-hover-bg)] hover:text-ink"
        >
          <ChevronLeft size={ICON.XS} />
          All providers
        </button>
        <div className="inline-flex items-center gap-2 text-label font-medium text-ink">
          <span className="inline-flex size-4 items-center justify-center text-ink-soft">
            <Mark />
          </span>
          {entry.label}
        </div>
      </div>

      <motion.div
        animate={shake}
        className="rounded-card bg-[var(--group-fill)] shadow-[inset_0_0_0_var(--border-width)_var(--line)] p-4 flex flex-col gap-3"
      >
        <Input
          id={fieldId}
          label={FIELD_LABEL[entry.field]}
          error={invalid ? emptyError : undefined}
          type={entry.field === "key" ? "password" : "text"}
          value={value}
          placeholder={entry.placeholder}
          aria-invalid={invalid || undefined}
          autoFocus={!still}
          spellCheck={false}
          autoComplete="off"
          disabled={checking}
          onChange={(event) => {
            setValue(event.currentTarget.value);
            if (invalid) setInvalid(false);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") submit();
          }}
          className="h-9.5 font-mono text-label"
        />

        {!modelsOpen ? (
          <button
            type="button"
            disabled={checking}
            onClick={() => setModelsOpen(true)}
            className="inline-flex items-center gap-1 self-start text-metadata text-muted transition-colors hover:text-ink"
          >
            <Plus size={ICON.XS} />
            Custom models
          </button>
        ) : (
          <motion.div
            initial={reduced ? false : { opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={reduced ? INSTANT : SPRING_DISCLOSURE}
          >
            <Input
              aria-label="Models"
              autoFocus={!still}
              value={modelsValue}
              placeholder="Optional, separated by commas"
              spellCheck={false}
              disabled={checking}
              onChange={(event) => setModelsValue(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") submit();
              }}
              className="h-9.5 text-label"
            />
          </motion.div>
        )}

        <div className="flex items-center justify-end pt-1">
          <Button variant="primary" size="md" busy={checking} onClick={submit}>
            {checking ? "Checking…" : "Check and save"}
          </Button>
        </div>
      </motion.div>
    </div>
  );
}

export function ModelStep({
  draft,
  editingProvider,
  busy,
  still,
  onSignInChatGpt,
  onPickProvider,
  onCancelEdit,
  onSaveProvider
}: {
  readonly draft: OnboardingDraft;
  readonly editingProvider: ListedProvider | null;
  readonly busy: boolean;
  readonly still: boolean;
  readonly onSignInChatGpt: () => void;
  readonly onPickProvider: (id: ListedProvider) => void;
  readonly onCancelEdit: () => void;
  readonly onSaveProvider: (id: ListedProvider, modelsCount: number) => void;
}): React.JSX.Element {
  const reduced = useReduced();
  const dir: 1 | -1 = editingProvider === null ? -1 : 1;
  const saved = draft.savedProvider;
  const savedEntry = saved === null ? null : PROVIDERS[saved];
  const modelsText = draft.savedModelsCount === 1 ? "1 model" : `${draft.savedModelsCount} models`;

  return (
    <AnimatePresence mode="wait" initial={false} custom={{ dir, reduced }}>
      {editingProvider === null ? (
        <SubSlide key="pick" dir={dir} still={still} className="flex flex-col gap-3.5">
          {saved !== null && savedEntry !== null && (
            <div className="flex items-center justify-between gap-3 rounded-card bg-[var(--success-bg)] shadow-[inset_0_0_0_var(--border-width)_var(--success-line)] px-3.5 py-2.5">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="grid size-5 shrink-0 place-items-center rounded-full bg-[var(--success)] text-white">
                  <Check size={ICON.XS} />
                </span>
                <div className="min-w-0 truncate text-label font-medium text-ink">
                  {savedEntry.label}
                  <span className="ml-2 font-normal text-muted">
                    {saved === "chatgpt" ? "Signed in" : modelsText}
                  </span>
                </div>
              </div>
              <span className="text-metadata font-medium text-ok">Saved</span>
            </div>
          )}

          <Button
            variant="primary"
            size="lg"
            busy={busy}
            className="w-full justify-center"
            leadingIcon={<OpenAIMark />}
            onClick={onSignInChatGpt}
          >
            {busy ? "Signing in…" : "Sign in with ChatGPT"}
          </Button>

          <div className="flex items-center gap-3 text-metadata text-muted">
            <span className="h-px flex-1 bg-line" />
            <span>or API key & local server</span>
            <span className="h-px flex-1 bg-line" />
          </div>

          <div className="grid grid-cols-2 gap-2">
            {LISTED.map((id) => {
              const { label, note, Mark } = PROVIDERS[id];
              const active = saved === id;
              return (
                <button
                  key={id}
                  type="button"
                  disabled={busy}
                  onClick={() => onPickProvider(id)}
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
                </button>
              );
            })}
          </div>
        </SubSlide>
      ) : (
        <SubSlide key={`config-${editingProvider}`} dir={dir} still={still}>
          <KeyConfigForm
            provider={editingProvider}
            checking={busy}
            still={still}
            onBack={onCancelEdit}
            onSave={(count) => onSaveProvider(editingProvider, count)}
          />
        </SubSlide>
      )}
    </AnimatePresence>
  );
}

export function MacStep({
  draft,
  onPatch
}: {
  readonly draft: OnboardingDraft;
  readonly onPatch: (patch: Partial<OnboardingDraft>) => void;
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-4">
      <div className={GROUP_CARD_CLASS}>
        <div className="flex items-center justify-between gap-3 px-3 py-3">
          <div className="min-w-0">
            <div className="text-label font-medium text-ink">Open Arden at login</div>
            <div className="text-metadata text-muted">Start quietly in the menu bar</div>
          </div>
          <SwitchControl
            checked={draft.openAtLogin}
            aria-label="Open Arden at login"
            onChange={(checked) => onPatch({ openAtLogin: checked })}
          />
        </div>

        <div className="flex items-center justify-between gap-3 px-3 py-3">
          <div className="min-w-0">
            <div className="text-label font-medium text-ink">Keep awake while working</div>
            <div className="text-metadata text-muted">Prevent sleep during active runs</div>
          </div>
          <SwitchControl
            checked={draft.keepAwake}
            aria-label="Keep awake while working"
            onChange={(checked) => onPatch({ keepAwake: checked })}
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
              value={draft.asideChord}
              options={ASIDE_CHORD_OPTIONS}
              onChange={(asideChord) => onPatch({ asideChord })}
            />
          </div>
          <div className="flex items-center justify-between gap-3 px-3 py-3">
            <div className="min-w-0">
              <div className="text-label font-medium text-ink">Quick capture</div>
              <div className="text-metadata text-muted">Save a quick note anywhere</div>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <Kbd keys={["⌘", "⇧", "Space"]} />
              <SwitchControl
                checked={draft.quickCapture}
                aria-label="Quick capture shortcut"
                onChange={(checked) => onPatch({ quickCapture: checked })}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function nextPermissionState(
  current: MacPermissionState,
  requiresRestart: boolean
): MacPermissionState {
  if (current === "allowed") return "idle";
  return requiresRestart ? "needs_restart" : "allowed";
}

function permissionButtonMeta(state: MacPermissionState): {
  readonly variant: "primary" | "quiet" | "secondary";
  readonly icon: typeof RotateCcw | typeof Check | undefined;
  readonly label: string;
} {
  if (state === "needs_restart") {
    return { variant: "primary", icon: RotateCcw, label: "Restart Arden" };
  }
  if (state === "allowed") {
    return { variant: "quiet", icon: Check, label: DECISION_WORD.allowed };
  }
  return { variant: "secondary", icon: undefined, label: "Allow…" };
}

export function PermissionsStep({
  draft,
  restarting,
  onPatch,
  onRestart
}: {
  readonly draft: OnboardingDraft;
  readonly restarting: boolean;
  readonly onPatch: (patch: Partial<OnboardingDraft>) => void;
  readonly onRestart: () => void;
}): React.JSX.Element {
  const modeMeta = approvalModeOf(draft.approvalMode);

  const activatePermission = (id: MacPermissionId, requiresRestart: boolean) => {
    const current = draft.permissions[id];
    if (current === "needs_restart") {
      onRestart();
      return;
    }
    onPatch({
      permissions: {
        ...draft.permissions,
        [id]: nextPermissionState(current, requiresRestart)
      }
    });
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <span className="px-1 text-metadata font-medium text-muted">When no rule fits</span>
        <SettingsSegmented
          label="When no rule fits"
          fill
          size="md"
          value={draft.approvalMode}
          options={APPROVAL_OPTIONS}
          onChange={(mode) => onPatch({ approvalMode: mode })}
        />
        <span className="px-1 text-metadata text-muted">{modeMeta.detail}</span>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="px-1 text-metadata font-medium text-muted">On this Mac</span>
        <div className={GROUP_CARD_CLASS}>
          {MAC_PERMISSIONS.map((perm) => {
            const state = draft.permissions[perm.id];
            const allowed = state === "allowed";
            const needsRestart = state === "needs_restart";
            const detailText = needsRestart
              ? "Applies after Arden restarts — you’ll return to this step"
              : perm.detail;
            const button = permissionButtonMeta(state);

            return (
              <div key={perm.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                <div className="min-w-0">
                  <div className="text-label font-medium text-ink">{perm.label}</div>
                  <div className="text-metadata text-muted">{detailText}</div>
                </div>
                <span className="inline-grid min-w-[var(--row-action-width)] shrink-0">
                  <Button
                    size="sm"
                    steady="compact"
                    disabled={restarting}
                    variant={button.variant}
                    leadingIcon={button.icon}
                    aria-pressed={allowed}
                    className={
                      allowed
                        ? "w-full bg-[var(--success-bg)] text-ok shadow-[inset_0_0_0_1px_var(--success-line)]"
                        : "w-full"
                    }
                    onClick={() => activatePermission(perm.id, perm.requiresRestart === true)}
                  >
                    {button.label}
                  </Button>
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function ConnectionsStep({
  draft,
  onPatch
}: {
  readonly draft: OnboardingDraft;
  readonly onPatch: (patch: Partial<OnboardingDraft>) => void;
}): React.JSX.Element {
  const toggleConnection = (id: ConnectionId) => {
    onPatch({
      connections: {
        ...draft.connections,
        [id]: !draft.connections[id]
      }
    });
  };

  return (
    <div className="grid grid-cols-2 gap-2.5">
      {CONNECTIONS.map((item) => {
        const added = draft.connections[item.id];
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
              variant={added ? "quiet" : "secondary"}
              leadingIcon={added ? Check : undefined}
              aria-pressed={added}
              className={
                added
                  ? "shrink-0 bg-[var(--paper)] text-ok shadow-[inset_0_0_0_1px_var(--success-line)]"
                  : "shrink-0"
              }
              onClick={() => toggleConnection(item.id)}
            >
              {added ? "Added" : "Connect"}
            </Button>
          </div>
        );
      })}
    </div>
  );
}

export function AppearanceStep({
  draft,
  onPatch
}: {
  readonly draft: OnboardingDraft;
  readonly onPatch: (patch: Partial<OnboardingDraft>) => void;
}): React.JSX.Element {
  const [previewOn, setPreviewOn] = useState(true);
  return (
    <div className="flex flex-col gap-3.5">
      <div className={GROUP_CARD_CLASS}>
        <div className="flex items-center justify-between gap-3 px-3 py-2.5">
          <span className="text-label font-medium text-ink">Theme</span>
          <SettingsSegmented
            label="Theme"
            value={draft.theme}
            options={THEME_OPTIONS}
            onChange={(theme) => onPatch({ theme })}
          />
        </div>

        <div className="flex items-center justify-between gap-3 px-3 py-3">
          <span className="text-label font-medium text-ink">Accent</span>
          <Swatches
            size="compact"
            label="Accent palette"
            value={draft.accent}
            options={ACCENT_SWATCHES}
            onChange={(accent) => onPatch({ accent })}
          />
        </div>

        <div className="flex items-center justify-between gap-3 px-3 py-2.5">
          <span className="text-label font-medium text-ink">Corners</span>
          <SettingsSegmented
            label="Corner shape"
            value={draft.cornerProfile}
            options={CORNER_OPTIONS}
            onChange={(cornerProfile) => onPatch({ cornerProfile })}
          />
        </div>

        <div className="flex items-center justify-between gap-3 px-3 py-2.5">
          <span className="text-label font-medium text-ink">Notifications</span>
          <SettingsSegmented
            label="Notifications"
            value={draft.notificationLevel}
            options={NOTIFICATION_OPTIONS}
            onChange={(notificationLevel) => onPatch({ notificationLevel })}
          />
        </div>
      </div>

      <div className="flex items-center justify-between gap-3 pt-1">
        <div className="flex items-center gap-2 min-w-0">
          <span className="px-3 py-1.5 text-metadata text-ink" style={USER_BUBBLE}>
            Summarize my morning
          </span>
          <span className="px-3 py-1.5 text-metadata text-ink-soft" style={ASSISTANT_BUBBLE}>
            3 events and 2 drafts waiting.
          </span>
        </div>
        <SwitchControl checked={previewOn} aria-label="Preview switch" onChange={setPreviewOn} />
      </div>
    </div>
  );
}
