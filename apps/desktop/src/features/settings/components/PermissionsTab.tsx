import {
  COMPUTER_INSTALLATION,
  COMPUTER_MODE,
  COMPUTER_PERMISSIONS,
  type ComputerSetup
} from "@arden-hq/protocol/computer";
import {
  DECISION_WORD,
  LOCKED_CATEGORIES,
  RULE_DECISION_WORD,
  type LockedCategory,
  type PermissionRuleItem
} from "@arden-hq/protocol/permissions";
import { formatBytes } from "@arden-hq/std/count";
import { useState, type ReactNode } from "react";
import { changeComputerSetup, readComputerSetup } from "@/api/computer";
import { listRules } from "@/api/permissions";
import { AddRule } from "@/components/domain/rules/AddRule";
import {
  LockedRuleRow,
  PermissionRuleRow,
  type RuleRowChassis
} from "@/components/domain/rules/PermissionRuleRow";
import {
  SETTINGS_GROUPS,
  settingsRules,
  ruleState,
  type SettingsRuleGroup
} from "@/components/domain/rules/ruleGroups";
import { useRuleList } from "@/components/domain/rules/useRuleList";
import {
  AlertCircle,
  ArrowUpRight,
  CheckCircle2,
  Circle,
  DashedCircle,
  type ArdenIcon
} from "@/components/icons";
import { Section, Stack } from "@/components/layout/Layout";
import { SettingsRows } from "@/components/layout/SettingsRows";
import { Text } from "@/components/layout/Text";
import { Button } from "@/components/ui/Button";
import { Meter, MeterField } from "@/components/ui/Meter";
import { StatusMark } from "@/components/ui/StatusMark";
import { APPROVAL_MODES, approvalModeOf } from "@/domain/approval/approvalModes";
import {
  SettingsDataRow,
  SettingsEmpty,
  SettingsError,
  SettingsLink,
  SettingsPageAction,
  SettingsRowAction,
  SettingsSegmented,
  SettingsSettingRow,
  SettingsSkeleton,
  SettingsSkeletonRows,
  SettingsSubHint,
  SettingsSubRow
} from "@/features/settings/components/SettingsPage";
import { useComputerControl } from "@/hooks/useComputerControl";
import { useDefaultApprovalMode } from "@/hooks/useDefaultApprovalMode";
import { useMutationState } from "@/hooks/useMutationState";
import { usePolledRead } from "@/hooks/usePolledRead";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { permissionsBridge } from "@/lib/desktop/bridge";
import {
  parseSystemPermissions,
  type GuardedFolderId,
  type SystemPermissionId,
  type SystemPermissionSnapshot
} from "@/lib/desktop/systemPermissions";
import { formatRelativePastAgo } from "@/lib/format/format";
import { userErrorText } from "@/lib/format/userErrorText";
import { useSubscription } from "@/lib/react/useSubscription";
import { ICON } from "@/lib/theme/icons";
import type { StatusTone } from "@/lib/theme/statusTone";
import { useStore } from "@/stores";

const APPROVAL_OPTIONS = APPROVAL_MODES.map(({ key, label }) => ({ value: key, label }));
const LOCKED_TITLE: Record<LockedCategory, string> = {
  move_money: "Move money",
  passwords: "Use your passwords",
  delete_account: "Delete accounts"
};
const GLOBAL_TITLE: Record<SettingsRuleGroup, string> = {
  ...RULE_DECISION_WORD,
  words: "In your words",
  guidance: "Guidance for Auto"
};
const settingsRow: RuleRowChassis = ({ icon, title, state, end, onContextMenu }) => (
  <SettingsDataRow
    columns="rule"
    lead={icon}
    title={title}
    cell={
      state === undefined ? undefined : (
        <span className="text-muted type-meta whitespace-nowrap">{state}</span>
      )
    }
    end={end.node}
    endKind={end.kind}
    onContextMenu={onContextMenu}
  />
);
const readRules = (): Promise<PermissionRuleItem[]> => listRules();

export function PermissionsTab(): React.JSX.Element {
  const { mode, setMode } = useDefaultApprovalMode();
  const list = useRuleList("permission-rules", readRules);
  const { rules, readFailed } = list;

  const global = (rules ?? []).filter((rule) => rule.list.kind === "global");
  const jobs = (rules ?? []).filter((rule) => rule.list.kind === "system");

  const row = (rule: PermissionRuleItem) => (
    <PermissionRuleRow
      key={rule.id}
      rule={rule}
      state={ruleState(rule, rules ?? [])}
      busy={list.busy(rule)}
      chassis={settingsRow}
      onDecide={(d) => list.decide(rule, d)}
      onRemove={() => list.remove(rule)}
      onSaved={list.saved}
    />
  );

  return (
    <>
      <AddRule
        list={{ kind: "global" }}
        also={{ label: "For Arden’s own jobs", list: { kind: "system" } }}
        rules={rules ?? []}
        align="end"
        trigger={({ open, expanded, disabled }) => (
          <SettingsPageAction>
            <Button
              size="md"
              aria-haspopup="menu"
              aria-expanded={expanded}
              disabled={disabled || list.refreshing || readFailed || rules === undefined}
              onClick={open}
            >
              Add rule
            </Button>
          </SettingsPageAction>
        )}
        onSaved={list.saved}
      />
      <SettingsRows>
        <SettingsSettingRow
          title="When no rule fits"
          detail={mode === undefined ? undefined : approvalModeOf(mode).detail}
          control={
            mode === undefined ? null : (
              <SettingsSegmented
                label="When no rule fits"
                value={mode}
                options={APPROVAL_OPTIONS}
                onChange={setMode}
              />
            )
          }
        />
      </SettingsRows>

      {readFailed && (
        <SettingsError
          title="Couldn’t list the rules"
          message={null}
          onRetry={() => void list.refresh()}
        />
      )}
      {list.failed && <SettingsError title="Couldn’t change the rule" message="Try again." />}
      {rules === undefined && !readFailed && (
        <SettingsSkeletonRows count={2} columns="rule" title={180} />
      )}

      {SETTINGS_GROUPS.map((d) => {
        const items = settingsRules(global, d);
        if (d !== "ask" && items.length === 0) return null;
        return (
          <Section key={`global:${d}`} label={GLOBAL_TITLE[d]}>
            <SettingsRows>
              {items.map(row)}
              {d === "ask" &&
                LOCKED_CATEGORIES.map((category) => (
                  <LockedRuleRow
                    key={category}
                    category={category}
                    title={LOCKED_TITLE[category]}
                    chassis={settingsRow}
                  />
                ))}
            </SettingsRows>
          </Section>
        );
      })}

      {jobs.length > 0 && (
        <Section label="Arden’s own jobs">
          <SettingsRows>
            {SETTINGS_GROUPS.flatMap((group) => settingsRules(jobs, group)).map(row)}
          </SettingsRows>
        </Section>
      )}

      <SystemPermissionsSection />
      <ComputerControlSection />
      <ImageSitesSection />
    </>
  );
}

type SysPermState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; value: SystemPermissionSnapshot };
type SysPermBusy = SystemPermissionId | GuardedFolderId | "recheck" | "reopen";
type Mark = "allowed" | "denied" | "notAsked" | "asking" | "off" | "reopen" | "unknown";

const LOAD_FAILED = "Couldn’t check permissions. Try Check again.";
const FOLDER_NAMES: Record<GuardedFolderId, string> = {
  desktop: "Desktop",
  documents: "Documents",
  downloads: "Downloads"
};
const MARKS: Record<Mark, { icon: ArdenIcon; label: string; tone: StatusTone }> = {
  allowed: { icon: CheckCircle2, label: DECISION_WORD.allowed, tone: "ok" },
  denied: { icon: AlertCircle, label: "Not allowed", tone: "warn" },
  notAsked: { icon: DashedCircle, label: "Not asked yet", tone: "neutral" },
  asking: { icon: DashedCircle, label: "Asking macOS…", tone: "neutral" },
  off: { icon: Circle, label: "Off", tone: "neutral" },
  reopen: { icon: DashedCircle, label: "Applies after Arden restarts", tone: "neutral" },
  unknown: { icon: Circle, label: "Can’t check", tone: "neutral" }
};
const SYSTEM_ROWS: ReadonlyArray<{
  id: SystemPermissionId;
  title: string;
  rebuiltTitle?: string;
  reopenId?: "fullDiskAccess" | "screenRecording";
  deniedAsOff?: boolean;
  notDetermined?: "ask" | "guide";
}> = [
  {
    id: "screenRecording",
    title: "Screen Recording",
    rebuiltTitle: "Screen & System Audio Recording",
    reopenId: "screenRecording",
    notDetermined: "ask"
  },
  { id: "notifications", title: "Notifications", notDetermined: "guide" },
  { id: "microphone", title: "Microphone", notDetermined: "ask" }
];

function StateMark({ mark }: { mark: Mark }) {
  const { icon: Glyph, label, tone } = MARKS[mark];
  return (
    <StatusMark kind="glyph" tone={tone} label={label}>
      <Glyph size={ICON.MD} spin={mark === "asking" ? "ring" : undefined} aria-hidden />
    </StatusMark>
  );
}

function SystemPermissionsSection(): React.JSX.Element | null {
  const bridge = permissionsBridge();
  const [state, setState] = useState<SysPermState>({ kind: "loading" });
  const mutation = useMutationState<SysPermBusy>();

  useSubscription(() => {
    if (!bridge) return;
    let active = true;
    const update = (value: unknown) => {
      if (!active) return;
      try {
        setState({ kind: "ready", value: parseSystemPermissions(value) });
      } catch {
        setState({ kind: "error", message: LOAD_FAILED });
      }
    };
    const unsubscribe = bridge.onChanged(update);
    void bridge
      .status()
      .then(update)
      .catch(() => {
        if (active) setState({ kind: "error", message: LOAD_FAILED });
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [bridge]);
  if (!bridge) return null;

  const perform = (id: SysPermBusy, action: () => Promise<unknown>) =>
    void mutation.runAs(
      id,
      async () => setState({ kind: "ready", value: parseSystemPermissions(await action()) }),
      () => "Open System Settings → Privacy & Security to change permissions."
    );

  const ready = state.kind === LOAD_PHASE.ready;
  const snapshot = ready ? state.value : undefined;
  const locked = mutation.busy || (snapshot?.folders.some((f) => f.status === "asking") ?? false);
  const statusOf = (id: SystemPermissionId) =>
    snapshot?.permissions.find((item) => item.id === id)?.status;
  const fullDisk = statusOf("fullDiskAccess") === "granted";
  const rebuiltPrivacy = snapshot?.privacyStyle === "rebuilt";

  const guideBtn = (id: SystemPermissionId, label: "Turn on" | "Turn off" | "Open") => (
    <SettingsRowAction
      trailingIcon={ArrowUpRight}
      title="Opens System Settings"
      disabled={locked}
      onClick={() => perform(id, () => bridge.guide(id))}
    >
      {label}
    </SettingsRowAction>
  );

  const permRow = (
    title: string,
    id: SystemPermissionId,
    opts?: {
      reopenId?: "fullDiskAccess" | "screenRecording";
      deniedAsOff?: boolean;
      notDetermined?: "ask" | "guide";
    }
  ) => {
    let mark: Mark = "unknown";
    let control: ReactNode = guideBtn(id, "Turn on");
    const s = statusOf(id);
    if (s === "granted") {
      mark = "allowed";
      control = guideBtn(id, "Turn off");
    } else if (s === "denied") {
      if (opts?.reopenId && snapshot?.reopen.includes(opts.reopenId)) {
        mark = "reopen";
        control = (
          <SettingsRowAction
            title="macOS applies this after Arden restarts"
            disabled={locked}
            onClick={() => perform("reopen", () => bridge.reopen())}
          >
            Restart Arden
          </SettingsRowAction>
        );
      } else {
        mark = opts?.deniedAsOff ? "off" : "denied";
        control = guideBtn(id, "Turn on");
      }
    } else if (s === "notDetermined" && opts?.notDetermined) {
      mark = "notAsked";
      control =
        opts.notDetermined === "guide" ? (
          guideBtn(id, "Turn on")
        ) : (
          <SettingsRowAction
            title="macOS asks you now"
            disabled={locked}
            onClick={() => perform(id, () => bridge.guide(id))}
          >
            Allow…
          </SettingsRowAction>
        );
    }
    return (
      <SettingsSettingRow
        key={id}
        title={title}
        lead={<StateMark mark={ready ? mark : "unknown"} />}
        control={ready ? control : <SettingsSkeleton width={90} />}
      />
    );
  };

  const folderRows = (snapshot?.folders ?? [])
    .filter((f) => f.status !== "missing")
    .map((f) => {
      let mark: Mark = "notAsked";
      let control: ReactNode = (
        <SettingsRowAction
          title="macOS asks you now"
          disabled={locked}
          onClick={() => perform(f.id, () => bridge.ask(f.id))}
        >
          Allow…
        </SettingsRowAction>
      );
      if (fullDisk) {
        mark = "allowed";
        control = null;
      } else if (f.status === "granted") {
        mark = "allowed";
        control = guideBtn("files", "Turn off");
      } else if (f.status === "denied") {
        mark = "denied";
        control = guideBtn("files", "Turn on");
      } else if (f.status === "asking") {
        mark = "asking";
        control = <SettingsRowAction disabled>Waiting for macOS</SettingsRowAction>;
      }
      return (
        <SettingsSubRow
          key={f.id}
          lead={<StateMark mark={mark} />}
          title={FOLDER_NAMES[f.id]}
          control={control}
        />
      );
    });

  const status = state.kind === LOAD_PHASE.error ? state.message : (mutation.error ?? undefined);
  const visibleFolders = (snapshot?.folders ?? []).filter((f) => f.status !== "missing");
  let filesMark: Mark = "notAsked";
  if (visibleFolders.some((f) => f.status === "granted")) filesMark = "allowed";
  else if (visibleFolders.some((f) => f.status === "denied")) filesMark = "denied";

  return (
    <Section
      label="On this Mac"
      foot={
        <Stack row gap="xs">
          {status !== undefined && <span role="status">{status}</span>}
          {mutation.isBusy("recheck") ? (
            "Checking…"
          ) : (
            <SettingsLink onClick={() => perform("recheck", () => bridge.recheck())}>
              Check again
            </SettingsLink>
          )}
        </Stack>
      }
    >
      <SettingsRows>
        {rebuiltPrivacy && !fullDisk && folderRows.length > 0 && (
          <>
            <SettingsSettingRow
              title="Files & Folders"
              lead={<StateMark mark={filesMark} />}
              control={ready ? guideBtn("files", "Open") : <SettingsSkeleton width={90} />}
            />
            {folderRows}
          </>
        )}
        {permRow("Full Disk Access", "fullDiskAccess", {
          reopenId: "fullDiskAccess",
          deniedAsOff: true
        })}
        {(!rebuiltPrivacy || fullDisk) && (
          <>
            {!fullDisk && folderRows.length > 0 && (
              <SettingsSubHint>Or choose folders</SettingsSubHint>
            )}
            {folderRows}
          </>
        )}
        {SYSTEM_ROWS.map((r) =>
          permRow(rebuiltPrivacy && r.rebuiltTitle ? r.rebuiltTitle : r.title, r.id, r)
        )}
        <SettingsSettingRow
          title="Location"
          lead={<StateMark mark="unknown" />}
          control={ready ? guideBtn("location", "Turn on") : <SettingsSkeleton width={90} />}
        />
      </SettingsRows>
    </Section>
  );
}

type SetupAction = "install" | "stopInstall" | "permissions";
const setupRunning = (s: ComputerSetup) =>
  s.permissions.kind === COMPUTER_PERMISSIONS.running ||
  s.installation.kind === COMPUTER_INSTALLATION.downloading ||
  s.installation.kind === COMPUTER_INSTALLATION.verifying ||
  s.installation.kind === COMPUTER_INSTALLATION.waiting;

function setupParts(setup: ComputerSetup): {
  detail: ReactNode;
  control?: { label: string; action: SetupAction };
} {
  const { installation: inst, permissions: perm } = setup;
  if (inst.kind === COMPUTER_INSTALLATION.installed) {
    if (perm.kind === COMPUTER_PERMISSIONS.granted)
      return {
        detail: "Permissions granted",
        control: { label: "Check permissions", action: "permissions" }
      };
    if (perm.kind === COMPUTER_PERMISSIONS.running)
      return { detail: "Waiting for permissions in System Settings" };
    if (perm.kind === COMPUTER_PERMISSIONS.failed)
      return { detail: perm.message, control: { label: "Set permissions", action: "permissions" } };
    return {
      detail: `Cua Driver ${setup.version} installed`,
      control: { label: "Set permissions", action: "permissions" }
    };
  }
  switch (inst.kind) {
    case COMPUTER_INSTALLATION.unsupported:
      return { detail: "Available on macOS" };
    case COMPUTER_INSTALLATION.disabled:
      return { detail: "Off", control: { label: "Enable computer use", action: "install" } };
    case COMPUTER_INSTALLATION.downloading:
      return {
        detail: (
          <MeterField
            compact
            readout={`${formatBytes(inst.receivedBytes, { base: 1000 })} of ${formatBytes(inst.totalBytes, { base: 1000 })}`}
          >
            <Meter value={inst.receivedBytes} max={inst.totalBytes} label="Download" />
          </MeterField>
        ),
        control: { label: "Stop download", action: "stopInstall" }
      };
    case COMPUTER_INSTALLATION.verifying:
      return {
        detail: "Verifying and installing…",
        control: { label: "Stop", action: "stopInstall" }
      };
    case COMPUTER_INSTALLATION.waiting:
      return {
        detail: "Waiting for computer use to be idle",
        control: { label: "Stop update", action: "stopInstall" }
      };
    case COMPUTER_INSTALLATION.failed:
      return { detail: inst.message, control: { label: "Retry", action: "install" } };
  }
}

function ComputerControlSection() {
  const control = useComputerControl();
  const setup = usePolledRead({ read: readComputerSetup, running: setupRunning, everyMs: 1000 });
  const { busy: pending, error, run } = useMutationState();
  const parts = setup.state.kind === LOAD_PHASE.ready ? setupParts(setup.state.value) : undefined;

  let helperControl: ReactNode;
  if (parts?.control !== undefined) {
    const { action, label } = parts.control;
    helperControl = (
      <Button
        size="sm"
        variant="secondary"
        disabled={pending}
        onClick={() => {
          if (!pending)
            void run(
              () => setup.apply(() => changeComputerSetup(action)),
              (cause) => userErrorText(cause, "Could not set up computer use. Try again.")
            );
        }}
      >
        {pending ? "Updating…" : label}
      </Button>
    );
  } else if (setup.state.kind === LOAD_PHASE.failed) {
    helperControl = (
      <Button size="sm" variant="secondary" onClick={setup.retry}>
        Retry
      </Button>
    );
  }

  return (
    <Section
      label="Computer control"
      foot={error ?? control.error}
      anchor="permissions-computer-control"
    >
      <SettingsRows>
        <SettingsSettingRow
          title="Native helper"
          detail={
            parts?.detail ??
            (setup.state.kind === LOAD_PHASE.failed ? setup.state.message : "Checking setup…")
          }
          control={helperControl}
        />
        <SettingsSettingRow
          title={
            control.status?.mode === COMPUTER_MODE.paused ? "Paused by you" : "Native app control"
          }
          control={
            <Button
              size="sm"
              variant="secondary"
              disabled={control.pending || control.status === undefined}
              onClick={() => void control.change()}
            >
              {control.label}
            </Button>
          }
        />
      </SettingsRows>
    </Section>
  );
}

function ImageSitesSection() {
  const sites = useStore((s) => s.prefs.imageSites);
  const setPref = useStore((s) => s.setPref);
  return (
    <Section
      label="Images that show by themselves"
      meta={`${sites.length}`}
      anchor="permissions-images"
    >
      {sites.length === 0 ? (
        <SettingsEmpty title="None yet" />
      ) : (
        <SettingsRows>
          {sites.toReversed().map((site) => (
            <SettingsDataRow
              key={site.host}
              columns="recipe"
              title={site.host}
              cell={
                <Text as="span" size="label" tone="muted" wrap="clip">
                  {`Added ${formatRelativePastAgo(site.addedAt)}`}
                </Text>
              }
              end={
                <Button
                  variant="quiet"
                  size="sm"
                  onClick={() =>
                    setPref(
                      "imageSites",
                      sites.filter((k) => k.host !== site.host)
                    )
                  }
                >
                  Remove
                </Button>
              }
            />
          ))}
        </SettingsRows>
      )}
    </Section>
  );
}
