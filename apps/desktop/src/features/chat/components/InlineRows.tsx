import { Button } from "@/components/ui/Button";
import { prefetchSession } from "@/actions/prefetch";
import { useRowMenu } from "@/components/ui/rowMenu";
import { SpaceName } from "@/components/domain/space-mark/SpaceName";
import { WorkList, WorkListRow } from "@/components/layout/WorkList";
import { sessionByRef } from "@/stores/session-sets";
import type { MenuEntry } from "@/lib/menu/model";
import { createContext, memo, use, useCallback, useRef, useState } from "react";
import { WorkRow } from "@/components/domain/WorkRows";
import { usePreview } from "@/components/domain/preview/usePreview";
import { openTaskPeek, stopFailure, stopTask, useTaskPage, useTaskStore } from "@/stores/tasks";
import { useStore } from "@/stores";
import { automationsRemote } from "@/stores/server-lists";
import {
  INLINE_ROWS_MAX_LINES,
  parseInlineRows,
  type InlineRowRef,
  INLINE_ROW_REF_KIND,
  APP_DESTINATION_REF_KIND
} from "@/lib/navigation/appDestination";
import { entityHref } from "@/lib/navigation/entityReferences";
import {
  automationScheduleLabel,
  automationStatusWord
} from "@/domain/automation/automationLabels";
import { navigateToTaskSource, openAutomationTarget } from "@/actions/navigation";
import { updateSpaceTask, type SpaceTask } from "@/api/spaces";
import { ContextMenu } from "@/components/ui/ContextMenu";
import { sessionMenuEntries } from "@/components/domain/session-menu/SessionContextMenu";
import { sessionMenuHandlers } from "@/components/domain/session-menu/useSessionMenu";
import { taskMenuEntries, type TaskMenuHandlers } from "@/actions/taskMenu";
import { copyLinkEntry } from "@/lib/menu/menuEntries";
import { stateOf, WORK_STATE } from "@/domain/work/workState";
import { chatSpaceName } from "@/domain/chat/chatPlace";
import { showNotice } from "@/lib/toast/toast";
import { switchSession } from "@/actions/sessions";
import { formatRelativePast } from "@/lib/format/format";
import { setDragPayload, type DragPayload } from "@/lib/dom/drag";
import { DragDropVertical } from "@/components/icons";
import "@/components/ui/work-rows.css";
import "@/components/layout/authored-rows.css";
import "@/features/chat/components/inline-rows.css";
import { useLatest } from "@/lib/react/useLatest";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { CORNER } from "@/components/layout/corners";
import { useMirror } from "@/lib/react/useMirror";
import { SPACE_TASK_SOURCE_KIND } from "@/lib/protocolValues/spaces";
import {
  SESSION_MENU_ENTRY_ID,
  isSessionMenuEntry
} from "@/components/domain/session-menu/sessionMenuEntryId";
import { LOAD_PHASE } from "@/lib/data/loadView";

const PAGE_ROWS = 10;

const RowNames = createContext<((href: string, name: string) => void) | null>(null);

function useRowName(href: string, name: string | undefined): void {
  const report = use(RowNames);
  useMirror(
    name,
    (named) => {
      if (named !== undefined) report?.(href, named);
    },
    { restartOn: [report, href] }
  );
}

function rowDrag(item: DragPayload, label: string) {
  return {
    draggable: true,
    onDragStart: (event: React.DragEvent) => {
      event.stopPropagation();
      setDragPayload(event.dataTransfer, [item], label);
    }
  };
}

export function InlineRowsPlaceholder({ body }: { readonly body: string }): React.JSX.Element {
  const lines = body.split("\n").filter((line) => line.trim().length > 0).length;
  return (
    <div className="inline-rows" {...CORNER.menu} aria-hidden>
      {Array.from({ length: Math.min(Math.max(lines, 1), INLINE_ROWS_MAX_LINES) }, (_, index) => (
        <div key={index} className="inline-rows__skeleton" {...CORNER.fill} />
      ))}
    </div>
  );
}

export const InlineRows = memo(function InlineRows({ body }: { readonly body: string }) {
  const refs = parseInlineRows(body);
  const [count, setCount] = useState(PAGE_ROWS);
  const names = useRef(new Map<string, string>());
  const report = useCallback((href: string, name: string) => {
    names.current.set(href, name);
  }, []);
  const more = useLatest(() =>
    setCount((shown) => Math.min(shown + PAGE_ROWS, refs?.length ?? shown))
  );
  const scroller = useCallback(
    (node: HTMLDivElement | null) => {
      if (node === null) return;
      const page = () => {
        const remaining = node.scrollHeight - node.scrollTop - node.clientHeight;
        if (node.scrollTop > 0 && remaining <= 48) more.current();
      };
      page();
      node.addEventListener("scroll", page, { passive: true });
      const observer = new ResizeObserver(page);
      observer.observe(node);
      return () => {
        observer.disconnect();
        node.removeEventListener("scroll", page);
      };
    },
    [more]
  );
  if (refs === null) return null;
  const shown = refs.slice(0, count);
  return (
    <RowNames value={report}>
      <div className="inline-rows" {...CORNER.menu} data-reveal-scope>
        <Button
          variant="bare"
          className="inline-rows__grip"
          data-reveal
          aria-label={`Drag all ${refs.length} rows`}
          draggable
          onDragStart={(event) => {
            const sessions = useStore.getState().sessions;
            const carried = refs.flatMap(
              (ref): { readonly item: DragPayload; readonly label: string }[] => {
                if (ref.kind !== INLINE_ROW_REF_KIND.ref) return [];
                const destination = ref.destination;
                const label = names.current.get(ref.href) ?? ref.href;
                if (destination.kind !== APP_DESTINATION_REF_KIND.session)
                  return [{ item: { kind: "ref", label, href: ref.href }, label }];
                const session = sessionByRef(sessions, destination.session_ref);
                return session
                  ? [{ item: { kind: "chat", session_id: session.session_id }, label }]
                  : [];
              }
            );
            setDragPayload(
              event.dataTransfer,
              carried.map((row) => row.item),
              carried.map((row) => row.label).join("\n")
            );
          }}
        >
          <DragDropVertical aria-hidden />
        </Button>
        <WorkList ref={scroller}>
          {shown.map((ref, index) => (
            <InlineRow
              key={ref.kind === INLINE_ROW_REF_KIND.ref ? `${ref.href}:${index}` : `bad:${index}`}
              row={ref}
            />
          ))}
        </WorkList>
      </div>
    </RowNames>
  );
});

function InlineRow({ row }: { readonly row: InlineRowRef }) {
  if (row.kind === INLINE_ROW_REF_KIND.unreadable)
    return <UnresolvedRow label={row.text} state="Unreadable" />;
  if (
    row.destination.kind === APP_DESTINATION_REF_KIND.task ||
    row.destination.kind === APP_DESTINATION_REF_KIND.taskFile
  ) {
    return <InlineWorkRow itemId={row.destination.item_id} />;
  }
  if (
    row.destination.kind === APP_DESTINATION_REF_KIND.automation &&
    row.destination.automation_ref !== undefined
  ) {
    return <InlineAutomationRow automationRef={row.destination.automation_ref} />;
  }
  if (row.destination.kind === APP_DESTINATION_REF_KIND.session) {
    return <InlineSessionRow sessionRef={row.destination.session_ref} />;
  }
  return <UnresolvedRow label="A place in Arden" state="Not shown" />;
}

function spaceRecords() {
  const { recordOrder, recordsById } = useStore.getState().spaces;
  return recordOrder.flatMap((id) => (recordsById[id] ? [recordsById[id]] : []));
}

function failed(id: string, title: string): (error: unknown) => void {
  return (error) =>
    showNotice(
      {
        title,
        detail: reportActionFailure("update Task from a message", error, { context: { id } }),
        status: { word: "failed", tone: "danger" }
      },
      id
    );
}

function inlineTaskHandlers(item: SpaceTask): TaskMenuHandlers {
  const failure = failed(`inline-task:${item.item_id}`, "Couldn’t update the Task");
  return {
    change: (patch) => void updateSpaceTask(item, patch).catch(failure),
    stop: () =>
      void stopTask(item).then(() => {
        const detail = stopFailure(useTaskStore.getState().stops.get(item.item_id));
        if (detail !== null) {
          showNotice(
            { title: "Couldn’t stop the Task", detail, status: { word: "failed", tone: "danger" } },
            `inline-task-stop:${item.item_id}`
          );
        }
      }),
    openSource: () => {
      const origin = item.sources.find((source) => source.kind === SPACE_TASK_SOURCE_KIND.chat);
      if (origin) void navigateToTaskSource(origin);
    }
  };
}

function InlineWorkRow({ itemId }: { readonly itemId: string }) {
  const { page, phase } = useTaskPage({ itemId });
  const spaceTitle = useStore(
    (state) =>
      state.spaces.overview?.spaces.find(
        (space) =>
          space.key === page?.items.find((candidate) => candidate.item_id === itemId)?.space_id
      )?.title
  );
  const item = page?.items.find((candidate) => candidate.item_id === itemId);
  const menu = useRowMenu();
  const preview = usePreview(item === undefined ? undefined : { kind: "task", id: itemId }, {
    label: item?.text
  });
  useRowName(entityHref("task", itemId), item?.text);
  if (item === undefined) {
    return phase === LOAD_PHASE.loading ? (
      <div className="inline-rows__skeleton" {...CORNER.fill} aria-hidden />
    ) : (
      <UnresolvedRow label="A Task" state="Archived" />
    );
  }
  return (
    <>
      <WorkRow
        item={item}
        spaceTitle={spaceTitle ?? ""}
        showSpace={spaceTitle !== undefined}
        onOpen={(target) => openTaskPeek(target.item_id, target)}
        mainTrigger={{ ...menu.triggers, ...preview.triggerProps }}
      />
      {preview.card}
      <ContextMenu
        state={menu.position}
        onClose={menu.close}
        ariaLabel={`${item.text} actions`}
        entries={
          menu.position
            ? taskMenuEntries({
                item,
                state: stateOf(item),
                running: stateOf(item) === WORK_STATE.working,
                surface: "elsewhere",
                mutable: true,
                handlers: inlineTaskHandlers(item)
              })
            : []
        }
      />
    </>
  );
}

function InlineSessionRow({ sessionRef }: { readonly sessionRef: string }) {
  const session = useStore((state) => sessionByRef(state.sessions, sessionRef));
  const spaceTitle = useStore((state) =>
    chatSpaceName(
      session?.name,
      state.spaces.overview?.spaces.find((space) => space.key === session?.space_id)?.title
    )
  );
  const pinned = useStore(
    (state) => session !== undefined && state.prefs.pinnedSessionIds.includes(session.session_id)
  );
  const name = session?.name ?? undefined;
  const menu = useRowMenu();
  const preview = usePreview(
    session === undefined ? undefined : { kind: "session", ref: sessionRef },
    {
      label: session?.name ?? "Untitled chat",
      warm: () => session && void prefetchSession(session.session_id)
    }
  );
  useRowName(`arden:session/${encodeURIComponent(sessionRef)}`, name);
  if (session === undefined) return <UnresolvedRow label="A chat" state="Not found" />;
  return (
    <WorkListRow
      live
      drag={rowDrag({ kind: "chat", session_id: session.session_id }, name ?? "Untitled chat")}
      main={{
        kind: "action",
        trigger: {
          onClick: () => void switchSession(session.session_id),
          ...menu.triggers,
          ...preview.triggerProps
        }
      }}
      label={session.name ?? "Untitled chat"}
      detail={
        session.space_id && spaceTitle !== null ? (
          <SpaceName spaceKey={session.space_id}>{spaceTitle.toLowerCase()}</SpaceName>
        ) : (
          ""
        )
      }
      time={formatRelativePast(session.last_activity)}
      state={
        <span className="work-table__state" data-s="done">
          {session.message_count}
          <i className="sr-only"> messages</i>
        </span>
      }
    >
      {preview.card}
      <ContextMenu
        state={menu.position}
        onClose={menu.close}
        ariaLabel={`${session.name ?? "Untitled chat"} actions`}
        entries={
          menu.position
            ? sessionMenuEntries({
                target: {
                  spaceId: session.space_id ?? null,
                  publicRef: session.public_ref ?? null,
                  pinned
                },
                spaces: spaceRecords(),
                handlers: sessionMenuHandlers(session.session_id, { rename: () => undefined })
              }).filter((entry) => !isSessionMenuEntry(entry, SESSION_MENU_ENTRY_ID.rename))
            : []
        }
      />
    </WorkListRow>
  );
}

function InlineAutomationRow({ automationRef }: { readonly automationRef: string }) {
  const automation = automationsRemote
    .useValue()
    ?.find((candidate) => candidate.automation_ref === automationRef);
  const menu = useRowMenu();
  const preview = usePreview(
    automation === undefined ? undefined : { kind: "automation", ref: automationRef },
    { label: automation?.name }
  );
  useRowName(entityHref("automation", automationRef), automation?.name);
  if (automation === undefined) return <UnresolvedRow label="An automation" state="Not found" />;
  const entries: MenuEntry[] = [
    { id: "open", label: "Open", run: () => void openAutomationTarget(automation.task_id) },
    { id: "divider:copy", type: "separator" },
    copyLinkEntry({ kind: "automation", automation_ref: automationRef })
  ];
  const status = automationStatusWord(automation);
  return (
    <WorkListRow
      live={automation.enabled}
      drag={rowDrag(
        { kind: "ref", label: automation.name, href: entityHref("automation", automationRef) },
        automation.name
      )}
      main={{
        kind: "action",
        trigger: {
          onClick: () => void openAutomationTarget(automation.task_id),
          ...menu.triggers,
          ...preview.triggerProps
        }
      }}
      label={automation.name}
      detail={automationScheduleLabel(automation)}
      time={undefined}
      state={
        <span className="work-table__state" data-s={automation.enabled ? "open" : "deferred"}>
          {status}
        </span>
      }
    >
      {preview.card}
      <ContextMenu
        state={menu.position}
        onClose={menu.close}
        ariaLabel={`${automation.name} actions`}
        entries={entries}
      />
    </WorkListRow>
  );
}

function UnresolvedRow({ label, state }: { readonly label: string; readonly state: string }) {
  return (
    <WorkListRow
      main={{ kind: "static" }}
      quiet
      label={label}
      detail={undefined}
      time={undefined}
      state={
        <span className="work-table__state" data-s="deferred">
          {state}
        </span>
      }
    />
  );
}
