import "@/components/ui/setting-text.css";
import { DECISION_WORD } from "@arden-hq/protocol/permissions";
import { attempt } from "@arden-hq/std/attempt";
import clsx from "clsx";
import { AnimatePresence, motion } from "motion/react";
import {
  createContext,
  use,
  useId,
  useState,
  type ComponentProps,
  type Dispatch,
  type ReactNode,
  type SetStateAction
} from "react";
import { Check } from "@/components/icons";
import { Card, Stack, SurfaceBody, SurfaceHead, SurfacePage } from "@/components/layout/Layout";
import { MetricGrid, MetricTile } from "@/components/layout/MetricTile";
import {
  DependentSettingRow,
  SettingRow,
  SettingsDataRow,
  SettingsRows
} from "@/components/layout/SettingsRows";
import { Text } from "@/components/layout/Text";
import { Button } from "@/components/ui/Button";
import { Callout } from "@/components/ui/Callout";
import { InlineError } from "@/components/ui/InlineError";
import { Skeleton, SkeletonGroup } from "@/components/ui/Skeleton";
import { Slider, SliderSkeleton } from "@/components/ui/Slider";
import { Spinner } from "@/components/ui/Spinner";
import { StatusMark } from "@/components/ui/StatusMark";
import { SwitchControl } from "@/components/ui/SwitchControl";
import { createTabs } from "@/components/ui/Tabs";
import { useMutationState } from "@/hooks/useMutationState";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { EASE_OUT, MOTION } from "@/lib/motion/tokens";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { useLatest } from "@/lib/react/useLatest";
import { ICON } from "@/lib/theme/icons";
import { showNotice } from "@/lib/toast/toast";

interface SubPageHead {
  readonly title: string;
  readonly backLabel: string;
  readonly onBack: () => void;
}
type Claim<T> = { readonly owner: string; readonly value: T };
type HeadRegistry = {
  readonly setAction: Dispatch<SetStateAction<Claim<ReactNode> | null>>;
  readonly setSubPage: Dispatch<SetStateAction<Claim<SubPageHead> | null>>;
};

const SettingsHeadContext = createContext<HeadRegistry | null>(null);
const ChoiceTabs = createTabs<string>();
const release =
  <T,>(owner: string) =>
  (cur: Claim<T> | null): Claim<T> | null =>
    cur?.owner === owner ? null : cur;

export function SettingsPage({
  title,
  onClose,
  children
}: {
  title: string;
  onClose?: () => void;
  children: ReactNode;
}): React.JSX.Element {
  const titleId = useId();
  const [actionClaim, setAction] = useState<Claim<ReactNode> | null>(null);
  const [subPageClaim, setSubPage] = useState<Claim<SubPageHead> | null>(null);
  const [registry] = useState<HeadRegistry>(() => ({ setAction, setSubPage }));
  const sub = subPageClaim?.value ?? null;
  return (
    <SettingsHeadContext.Provider value={registry}>
      <SurfacePage kind="reading" labelledBy={titleId}>
        <SurfaceHead
          parent={sub ? { label: sub.backLabel, onOpen: sub.onBack } : undefined}
          title={sub?.title ?? title}
          titleId={titleId}
          actions={actionClaim?.value ?? null}
          onClose={onClose}
          row
        />
        <SurfaceBody>{children}</SurfaceBody>
      </SurfacePage>
    </SettingsHeadContext.Provider>
  );
}

export function SettingsPageAction({ children }: { children: ReactNode }): null {
  const registry = use(SettingsHeadContext);
  const owner = useId();
  useAfterLayout(() => {
    registry?.setAction({ owner, value: children });
  }, [children, owner, registry]);
  useAfterLayout(() => () => registry?.setAction(release(owner)), [owner, registry]);
  return null;
}

export function SettingsSubPage({ title, backLabel, onBack }: SubPageHead): null {
  const registry = use(SettingsHeadContext);
  const latestBack = useLatest(onBack);
  const owner = useId();
  useAfterLayout(() => {
    registry?.setSubPage({
      owner,
      value: { title, backLabel, onBack: () => latestBack.current() }
    });
  }, [registry, owner, title, backLabel, latestBack]);
  useAfterLayout(() => () => registry?.setSubPage(release(owner)), [owner, registry]);
  return null;
}

export {
  SettingRow as SettingsSettingRow,
  DependentSettingRow as SettingsSubRow,
  DependentSettingHint as SettingsSubHint,
  SettingsDataRow,
  SettingsDataHead as SettingsTableHead
} from "@/components/layout/SettingsRows";

export function SettingsSkeleton({ width }: { width: number }): React.JSX.Element {
  return (
    <SkeletonGroup inline>
      <Skeleton width={width} height={10} radius={5} />
    </SkeletonGroup>
  );
}

export function SettingsSkeletonRows({
  count = 3,
  columns,
  title,
  sub,
  cell
}: {
  count?: number;
  columns: ComponentProps<typeof SettingsDataRow>["columns"];
  title: number;
  sub?: number;
  cell?: number;
}): React.JSX.Element {
  return (
    <SettingsRows>
      {Array.from({ length: count }, (_, i) => (
        <SettingsDataRow
          key={i}
          columns={columns}
          title={<SettingsSkeleton width={title} />}
          sub={sub === undefined ? undefined : <SettingsSkeleton width={sub} />}
          cell={cell === undefined ? undefined : <SettingsSkeleton width={cell} />}
        />
      ))}
    </SettingsRows>
  );
}

type SegmentedOption<T extends string> = { readonly value: T; readonly label: string };

export function SettingsSegmented<T extends string>({
  options,
  value,
  onChange,
  label,
  variant = "segmented",
  size = "sm",
  fill
}: {
  options: ReadonlyArray<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  label?: string;
  variant?: "segmented" | "pill";
  size?: "sm" | "md";
  fill?: boolean;
}): React.JSX.Element {
  return (
    <ChoiceTabs.Tabs
      variant={variant}
      size={size}
      {...(fill !== undefined ? { fill } : {})}
      {...(label !== undefined ? { label } : {})}
      value={value}
      options={options}
      onChange={(next) => {
        const match = options.find((o) => o.value === next);
        if (match !== undefined) onChange(match.value);
      }}
    />
  );
}

export function SettingsSegmentRow<T extends string>({
  title,
  detail,
  label,
  value,
  options,
  onChange
}: {
  title: string;
  detail?: ReactNode;
  label?: string;
  value: T;
  options: ReadonlyArray<SegmentedOption<T>>;
  onChange: (value: T) => void;
}): React.JSX.Element {
  return (
    <SettingRow
      title={title}
      detail={detail}
      control={
        <SettingsSegmented
          label={label ?? title}
          value={value}
          options={options}
          onChange={onChange}
        />
      }
    />
  );
}

export function SettingsSwitchRow({
  title,
  detail,
  checked,
  disabled,
  ariaLabel,
  onChange
}: {
  title: string;
  detail?: ReactNode;
  checked: boolean | null;
  disabled?: boolean;
  ariaLabel?: string;
  onChange: (next: boolean) => void;
}): React.JSX.Element {
  return (
    <SettingRow
      title={title}
      detail={detail}
      control={
        checked === null ? (
          <SettingsSkeleton width={32} />
        ) : (
          <SwitchControl
            checked={checked}
            disabled={disabled}
            onChange={onChange}
            aria-label={ariaLabel ?? title}
          />
        )
      }
    />
  );
}

type SliderProps = ComponentProps<typeof Slider>;

export function SettingsSliderRow({
  title,
  detail,
  sub = false,
  label,
  value,
  ...slider
}: Omit<SliderProps, "value" | "label"> & {
  title: string;
  detail?: ReactNode;
  sub?: boolean;
  label?: string;
  value: number | null;
}): React.JSX.Element {
  const control =
    value === null ? (
      <SliderSkeleton />
    ) : (
      <Slider {...(slider as SliderProps)} label={label ?? title} value={value} />
    );
  return sub ? (
    <DependentSettingRow title={title} control={control} />
  ) : (
    <SettingRow title={title} detail={detail} control={control} />
  );
}

type SettingsStatusWord =
  | "Needs sign-in"
  | "Off"
  | "Not connected"
  | "Couldn’t connect"
  | "Can’t check"
  | typeof DECISION_WORD.allowed
  | "Not allowed"
  | "Not asked yet"
  | "Signed in"
  | "Not signed in"
  | `${number} account`
  | `${number} accounts`;

export function SettingsStatus({
  word,
  tone,
  title
}: {
  word: SettingsStatusWord;
  tone?: "warn" | "bad" | undefined;
  title?: string | undefined;
}): React.JSX.Element {
  return (
    <StatusMark kind="word" tone={tone} title={title}>
      {word}
    </StatusMark>
  );
}

export function SettingsFigures({
  figures
}: {
  figures: ReadonlyArray<{
    readonly label: string;
    readonly value: ReactNode;
    readonly sub: ReactNode;
  }>;
}): React.JSX.Element {
  return (
    <Card>
      <MetricGrid ruled>
        {figures.map((f) => (
          <MetricTile key={f.label} label={f.label} value={f.value} detail={f.sub} />
        ))}
      </MetricGrid>
    </Card>
  );
}

export function SettingsRowAction(
  props: Omit<ComponentProps<typeof Button>, "size" | "variant" | "steady" | "className">
): React.JSX.Element {
  return (
    <span className="inline-grid min-w-[var(--row-action-width)]">
      <Button size="sm" variant="secondary" steady="compact" className="w-full" {...props} />
    </span>
  );
}

export function SettingsLink({
  children,
  onClick
}: {
  children: ReactNode;
  onClick: () => void;
}): React.JSX.Element {
  return (
    <Button variant="bare" textRole="link" onClick={onClick}>
      {children}
    </Button>
  );
}

export function SettingsEmpty({
  title,
  detail,
  action
}: {
  title: string;
  detail?: ReactNode;
  action?: ReactNode;
}): React.JSX.Element {
  const has = (node: ReactNode) => node !== undefined && node !== null && node !== "";
  return (
    <Card>
      <Stack gap="md">
        <Stack gap="xs">
          <Text as="div" size="body" tone="muted">
            {title}
          </Text>
          {has(detail) && (
            <Text as="div" size="detail" tone="muted">
              {detail}
            </Text>
          )}
        </Stack>
        {has(action) && <Stack row>{action}</Stack>}
      </Stack>
    </Card>
  );
}

export function SettingsError({
  title,
  message,
  onRetry
}: {
  title: string;
  message: ReactNode;
  onRetry?: (() => void) | undefined;
}): React.JSX.Element {
  return (
    <Callout
      tone="bad"
      title={title}
      action={
        onRetry && (
          <Button size="sm" onClick={onRetry}>
            Retry
          </Button>
        )
      }
    >
      {message === "Failed to fetch" ? "Couldn’t reach Arden." : message}
    </Callout>
  );
}

const SAVE_CELL = "col-start-1 row-start-1 inline-flex items-center whitespace-nowrap";
const saveLabel = (state: "saving" | "saved") =>
  state === "saving" ? (
    <Stack row nowrap gap="xs">
      <Spinner size={ICON.XS} />
      Saving…
    </Stack>
  ) : (
    <Stack row nowrap gap="xs">
      <Check size={ICON.XS} className="text-ok" />
      Saved
    </Stack>
  );

export function SaveStatus({
  busy,
  saved,
  className
}: {
  busy: boolean;
  saved: boolean;
  className?: string;
}): React.JSX.Element {
  const settled = saved ? "saved" : "idle";
  const state = busy ? "saving" : settled;
  return (
    <div
      aria-live="polite"
      className={clsx(
        "grid h-5 items-center justify-items-end text-fixed-metadata leading-[calc(1/0.75)] text-muted",
        className
      )}
    >
      {(["saving", "saved"] as const).map((s) => (
        <span key={s} aria-hidden className={clsx(SAVE_CELL, "invisible")}>
          {saveLabel(s)}
        </span>
      ))}
      <AnimatePresence mode="wait" initial={false}>
        {state !== "idle" && (
          <motion.span
            key={state}
            className={clsx(SAVE_CELL, "tabular-nums")}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: MOTION.snap, ease: EASE_OUT }}
          >
            {saveLabel(state)}
          </motion.span>
        )}
      </AnimatePresence>
    </div>
  );
}

export interface SaveIndicator {
  busy: boolean;
  saved: boolean;
}

export function RestoreDefaultsButton({
  disabled = false,
  status,
  noticeTitle,
  restore
}: {
  disabled?: boolean | undefined;
  status?: SaveIndicator | undefined;
  noticeTitle: string;
  restore: () => (() => void | Promise<void>) | null | Promise<(() => void | Promise<void>) | null>;
}): React.JSX.Element {
  const { busy: pending, error, run, fail } = useMutationState();
  const onClick = async () => {
    if (pending) return;
    await run(
      async () => {
        const undo = await restore();
        if (undo)
          showNotice({
            title: noticeTitle,
            action: {
              label: "Undo",
              onClick: () =>
                void attempt(() => undo()).catch((cause: unknown) =>
                  fail(
                    `Couldn’t undo the defaults. ${reportActionFailure("undo restore defaults", cause)}`
                  )
                )
            }
          });
      },
      (cause) => `Couldn’t restore defaults. ${reportActionFailure("restore defaults", cause)}`
    );
  };
  return (
    <Stack row nowrap gap="md">
      {error && <InlineError>{error}</InlineError>}
      {status && <SaveStatus busy={status.busy} saved={status.saved} />}
      <Button
        size="md"
        variant="quiet"
        disabled={disabled || status?.busy || pending}
        onClick={() => void onClick()}
      >
        Restore defaults
      </Button>
    </Stack>
  );
}

export function RestoreDefaults<T extends object, K extends keyof T>({
  current,
  defaults,
  keys,
  apply,
  status,
  noun,
  also
}: {
  current: T;
  defaults: Pick<T, K>;
  keys: ReadonlyArray<K>;
  apply: (next: Pick<T, K>) => void | Promise<void>;
  status?: SaveIndicator;
  noun: string;
  also?: { atDefaults: boolean; restore: () => Promise<() => void | Promise<void>> } | undefined;
}): React.JSX.Element {
  const pick = (src: Pick<T, K>) => Object.fromEntries(keys.map((k) => [k, src[k]])) as Pick<T, K>;
  return (
    <RestoreDefaultsButton
      disabled={keys.every((k) => Object.is(current[k], defaults[k])) && (also?.atDefaults ?? true)}
      status={status}
      noticeTitle={`${noun} defaults selected`}
      restore={async () => {
        const previous = pick(current);
        await apply(pick(defaults));
        const undoAlso = await also?.restore();
        return async () => {
          await apply(previous);
          await undoAlso?.();
        };
      }}
    />
  );
}
