import { runApprovalPresentation } from "@/domain/approval/approvalFields";
import { RailList } from "@/components/layout/RailList";
import { RailContent } from "@/components/layout/RailPlace";
import { Section } from "@/components/layout/Layout";
import { attempt } from "@arden-hq/std/attempt";
import { GooglePermissionIssues } from "@/components/domain/GooglePermissionIssues";
import { formatClock } from "@arden-hq/std/time";
import { sleep } from "@arden-hq/std/sleep";
import { useMemo, useState, type ReactNode } from "react";
import { EmptyLine } from "@/components/ui/EmptyLine";
import { automationsRemote } from "@/stores/server-lists";
import type { InboxGroup, InboxItem, InboxView } from "@/api/inbox";
import { Button } from "@/components/ui/Button";
import { Skeleton, SkeletonGroup } from "@/components/ui/Skeleton";
import { useStore } from "@/stores";
import { InboxRow } from "@/components/domain/inbox/InboxRow";
import { dismissInboxGroup, dismissInboxItem } from "@/actions/inbox";
import { groupsFor, inboxLookupOf, type InboxLookup } from "@/domain/inbox/inboxView";
import { LOAD_PHASE } from "@/lib/data/loadView";

function clockTime(value: string): string {
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return "an unknown time";
  return formatClock(at);
}

function exitMs(): number {
  if (typeof getComputedStyle !== "function") return 0;
  const value = parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue("--motion-snap")
  );
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function useInboxLookup(): InboxLookup {
  const sessions = useStore((s) => s.sessions);
  const overview = useStore((s) => s.spaces.overview);
  const automations = automationsRemote.useValue();

  return useMemo(
    () =>
      inboxLookupOf({ sessions, spaces: overview?.spaces ?? [], automations: automations ?? [] }),
    [sessions, overview, automations]
  );
}

function InboxLoading() {
  return (
    <RailContent kind="loading">
      <SkeletonGroup>
        <Skeleton width="72%" height=".8125rem" />
        <Skeleton width="46%" height=".75rem" />
        <Skeleton width="64%" height=".8125rem" />
        <Skeleton width="38%" height=".75rem" />
      </SkeletonGroup>
    </RailContent>
  );
}

function InboxStale({ generatedAt, onRetry }: { generatedAt: string | null; onRetry: () => void }) {
  return (
    <RailContent>
      <p className="my-0 text-muted [font:var(--type-label)] leading-[var(--leading-body)]">
        {generatedAt
          ? `Showing what was here at ${clockTime(generatedAt)}. Arden isn’t answering right now.`
          : "Arden isn’t answering right now."}
      </p>
      <Button size="sm" variant="secondary" onClick={onRetry}>
        Retry
      </Button>
    </RailContent>
  );
}

export function InboxPeek({
  view,
  phase,
  extra,
  lane = "kind",
  onOpenItem,
  onRetry,
  onDismiss = dismissInboxItem,
  onDismissGroup = dismissInboxGroup
}: {
  view: InboxView | null;
  phase: InboxPeekPhase;
  extra?: { readonly title: string; readonly rows: ReactNode } | undefined;
  lane?: "kind" | "dot";
  onOpenItem: (item: InboxItem) => void;
  onRetry: () => void;
  onDismiss?: (item: InboxItem) => Promise<void>;
  onDismissGroup?: (group: InboxGroup) => Promise<void>;
}): React.JSX.Element {
  const lookup = useInboxLookup();

  const stale = phase === LOAD_PHASE.error;
  const groups = view ? groupsFor(view) : [];

  const [leaving, setLeaving] = useState<ReadonlySet<string>>(() => new Set());
  const leaveThen = async (keys: string[], write: () => Promise<void>) => {
    setLeaving((current) => new Set([...current, ...keys]));
    const exit = exitMs();
    if (exit > 0) await sleep(exit);
    await attempt(() => write()).finally(() => {
      setLeaving((current) => {
        const next = new Set(current);
        for (const key of keys) next.delete(key);
        return next;
      });
    });
  };
  const groupKeys = (group: InboxGroup) => group.items.map((item) => item.key);
  const groupLeaving = (group: InboxGroup) =>
    group.items.length > 0 && group.items.every((item) => leaving.has(item.key));
  const clear = Boolean(view) && !stale && groups.every(groupLeaving) && !extra;
  return (
    <div className="inbox-peek flex min-h-0 max-h-[inherit] flex-col">
      <RailList kind="sections">
        {stale && <InboxStale generatedAt={view?.generated_at ?? null} onRetry={onRetry} />}
        {!view && !stale && <InboxLoading />}
        {clear && (
          <RailContent>
            <EmptyLine>You’re clear</EmptyLine>
          </RailContent>
        )}
        <GooglePermissionIssues
          approvals={groups.flatMap((group) =>
            group.items.flatMap((item) =>
              item.source === "approval"
                ? [{ toolName: item.tool_name, presentation: runApprovalPresentation(item) }]
                : []
            )
          )}
          mutable={phase === LOAD_PHASE.ready}
        />
        {groups.map((group) => (
          <div
            key={group.key}
            className="data-[leaving]:overflow-hidden data-[leaving]:opacity-0 data-[leaving]:transition-opacity data-[leaving]:duration-fast data-[leaving]:ease-out"
            data-leaving={groupLeaving(group) || undefined}
          >
            <Section
              label={group.title}
              variant="rail"
              end={{
                kind: "text",
                node: (
                  <Button
                    variant="ghost"
                    size="sm"
                    data-reveal
                    aria-label={`Clear ${group.title}`}
                    disabled={phase !== LOAD_PHASE.ready}
                    onClick={() => void leaveThen(groupKeys(group), () => onDismissGroup(group))}
                  >
                    Clear
                  </Button>
                )
              }}
            >
              <ul className="flex flex-col gap-[var(--list-gap)] my-0 p-0 list-none [&>.inbox-row-shell]:gap-y-0! [&_.inbox-row-answer]:grid [&_.inbox-row-answer]:gap-2 [&_.inbox-row-answer]:col-[2/-1] [&_.inbox-row-answer]:pb-2">
                {group.items.map((item) => (
                  <InboxRow
                    key={item.key}
                    item={item}
                    lookup={lookup}
                    onOpen={onOpenItem}
                    onDismiss={(row) => leaveThen([row.key], () => onDismiss(row))}
                    leaving={leaving.has(item.key)}
                    lane={lane}
                    actionsEnabled
                    mutable={phase === LOAD_PHASE.ready}
                  />
                ))}
              </ul>
            </Section>
          </div>
        ))}
        {extra && (
          <Section label={extra.title} variant="rail">
            {extra.rows}
          </Section>
        )}
        {view?.truncated && !stale && !clear && (
          <RailContent>
            Only the newest {view.groups.reduce((total, group) => total + group.items.length, 0)} of{" "}
            {view.total_items} are listed. Clear some to see the rest.
          </RailContent>
        )}
      </RailList>
    </div>
  );
}

type InboxPeekPhase =
  | typeof LOAD_PHASE.idle
  | typeof LOAD_PHASE.loading
  | typeof LOAD_PHASE.ready
  | typeof LOAD_PHASE.error;
