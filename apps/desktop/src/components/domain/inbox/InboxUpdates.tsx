import { openInboxItem } from "@/actions/inbox";
import { fetchInbox } from "@/actions/inbox-view";
import { useMemo } from "react";
import { useStore } from "@/stores";
import { failuresOf } from "@/domain/inbox/inboxView";
import { InboxPeek } from "@/components/domain/inbox/InboxPeek";
import "@/components/layout/rail-notifications.css";

export function InboxUpdates({
  extra
}: {
  readonly extra?: { readonly title: string; readonly rows: React.ReactNode } | undefined;
}): React.JSX.Element {
  const inbox = useStore((s) => s.inbox.view);
  const view = useMemo(() => (inbox ? failuresOf(inbox) : null), [inbox]);
  const phase = useStore((s) => s.inbox.phase);
  return (
    <section className="sidebar-failures" aria-label="Failed">
      <InboxPeek
        extra={extra}
        lane="kind"
        view={view}
        phase={phase}
        onOpenItem={(item) => void openInboxItem(item)}
        onRetry={() => void fetchInbox()}
      />
    </section>
  );
}
