import "@/components/layout/table-layout.css";
import { DECISION_WORD } from "@arden-hq/protocol/permissions";
import "@/components/ui/setting-text.css";
import {
  createContext,
  use,
  useCallback,
  useId,
  useLayoutEffect,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode
} from "react";
import { ChevronLeft } from "@/components/icons";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { Button } from "@/components/ui/Button";
import { Callout } from "@/components/ui/Callout";
import { Card, SurfaceBody, SurfaceHead, SurfacePage } from "@/components/layout/Layout";
import { StatusMark } from "@/components/ui/StatusMark";
import { Skeleton, SkeletonGroup } from "@/components/ui/Skeleton";
import { useLatest } from "@/lib/react/useLatest";
import { ICON } from "@/lib/theme/icons";

interface SubPageHead {
  readonly title: string;
  readonly backLabel: string;
  readonly onBack: () => void;
}

interface Claim<T> {
  readonly owner: string;
  readonly value: T;
}

interface HeadRegistry {
  readonly claimAction: (claim: Claim<ReactNode>) => void;
  readonly releaseAction: (owner: string) => void;
  readonly claimSubPage: (claim: Claim<SubPageHead>) => void;
  readonly releaseSubPage: (owner: string) => void;
}

const release =
  <T,>(owner: string) =>
  (current: Claim<T> | null): Claim<T> | null =>
    current?.owner === owner ? null : current;

const SettingsHeadContext = createContext<HeadRegistry | null>(null);

export function SettingsPage({
  title,
  onClose,
  children
}: {
  title: string;
  onClose?: () => void;
  children: ReactNode;
}) {
  const titleId = useId();
  const [actionClaim, setActionClaim] = useState<Claim<ReactNode> | null>(null);
  const [subPageClaim, setSubPageClaim] = useState<Claim<SubPageHead> | null>(null);
  const [registry] = useState<HeadRegistry>(() => ({
    claimAction: setActionClaim,
    releaseAction: (owner) => setActionClaim(release(owner)),
    claimSubPage: setSubPageClaim,
    releaseSubPage: (owner) => setSubPageClaim(release(owner))
  }));
  const action = actionClaim?.value ?? null;
  const subPage = subPageClaim?.value ?? null;

  return (
    <SettingsHeadContext.Provider value={registry}>
      <SurfacePage kind="reading" labelledBy={titleId}>
        <SurfaceHead
          back={
            subPage ? (
              <button type="button" className="settings-page-back" onClick={subPage.onBack}>
                <ChevronLeft size={ICON.XS} aria-hidden="true" />
                {subPage.backLabel}
              </button>
            ) : undefined
          }
          title={subPage?.title ?? title}
          titleId={titleId}
          actions={action}
          onClose={onClose}
          row
        />
        <SurfaceBody>{children}</SurfaceBody>
      </SurfacePage>
    </SettingsHeadContext.Provider>
  );
}

export function SettingsPageAction({ children }: { children: ReactNode }) {
  const registry = use(SettingsHeadContext);
  const owner = useId();
  useLayoutEffect(() => {
    if (!registry) return;
    registry.claimAction({ owner, value: children });
  }, [children, owner, registry]);
  useLayoutEffect(() => () => registry?.releaseAction(owner), [owner, registry]);
  return null;
}

export function SettingsSubPage({ title, backLabel, onBack }: SubPageHead) {
  const registry = use(SettingsHeadContext);
  const latestBack = useLatest(onBack);
  const owner = useId();
  useLayoutEffect(() => {
    if (!registry) return;
    registry.claimSubPage({
      owner,
      value: { title, backLabel, onBack: () => latestBack.current() }
    });
  }, [registry, owner, title, backLabel, latestBack]);
  useLayoutEffect(() => () => registry?.releaseSubPage(owner), [owner, registry]);
  return null;
}

const present = (node: ReactNode): boolean => node !== undefined && node !== null && node !== "";

export {
  SettingRow as SettingsSettingRow,
  DependentSettingRow as SettingsSubRow,
  DependentSettingHint as SettingsSubHint,
  SettingsDataRow,
  SettingsDataHead as SettingsTableHead
} from "@/components/layout/SettingsRows";

export function SettingsSkeleton({ width }: { width: number }) {
  return (
    <SkeletonGroup className="settings-skeleton">
      <Skeleton width={width} height={10} radius={5} />
    </SkeletonGroup>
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
}) {
  return (
    <StatusMark kind="word" tone={tone} title={title}>
      {word}
    </StatusMark>
  );
}

export function SettingsTable({
  children,
  ...props
}: Omit<ComponentPropsWithoutRef<"table">, "className">) {
  const [focused, setFocused] = useState<HTMLElement>();
  const protect = useCallback(() => focused, [focused]);
  return (
    <EdgeScroll
      horizontal
      data-row-group=""
      protect={protect}
      onFocus={(event) => {
        setFocused(event.target);
        const reveal: ScrollIntoViewOptions & { container: "nearest" } = {
          block: "nearest",
          inline: "nearest",
          container: "nearest"
        };
        (event.target.closest("td, th") ?? event.target).scrollIntoView(reveal);
      }}
      onBlur={() => setFocused(undefined)}
    >
      <table className="settings-table" {...props}>
        {children}
      </table>
    </EdgeScroll>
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
}) {
  return (
    <Card>
      <div className="settings-figures">
        {figures.map((figure) => (
          <div key={figure.label} className="settings-figure">
            <div className="settings-figure-label">{figure.label}</div>
            <div className="settings-figure-value">{figure.value}</div>
            <div className="settings-figure-sub">{figure.sub}</div>
          </div>
        ))}
      </div>
    </Card>
  );
}

export function SettingsLink({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button type="button" className="settings-link" onClick={onClick}>
      {children}
    </button>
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
}) {
  return (
    <Card>
      <div className="settings-empty">
        <div className="settings-setting-title">{title}</div>
        {present(detail) && <div className="settings-setting-detail">{detail}</div>}
        {action && (
          <div className="settings-empty-action" data-line="">
            {action}
          </div>
        )}
      </div>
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
}) {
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
      {message}
    </Callout>
  );
}
