import { Spinner } from "@/components/ui/Spinner";
import { ICON } from "@/lib/theme/icons";
import { RefreshCw } from "@/components/icons";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Tooltip } from "@/components/ui/Tooltip";
import { ReleaseNotesLists } from "@/components/domain/ReleaseNotesLists";
import { actOnUpdate, useUpdateState } from "@/lib/desktop/appUpdate";
import { releaseDay, type UpdateNotes } from "@/lib/desktop/whatsNew";
import { CORNER } from "@/components/layout/corners";

export function UpdatePill(): React.JSX.Element | null {
  const { state, row } = useUpdateState();
  if (state.kind !== "ready" && state.kind !== "restarting") return null;
  const restarting = state.kind === "restarting";
  const notes = state.kind === "ready" ? state.notes : undefined;
  const hasNotes = notes !== undefined && (notes.new.length > 0 || notes.fixed.length > 0);
  return (
    <Tooltip
      label={
        hasNotes ? (
          <UpdateNotesCard version={state.version} notes={notes} />
        ) : (
          `Arden ${state.version} is ready. Restart to update`
        )
      }
      side="top"
      align={hasNotes ? "end" : "center"}
      className={
        hasNotes
          ? "grid! w-61! max-w-none! gap-3 p-3! border border-line rounded-menu! text-ink! bg-[var(--floating)]! shadow-pop! text-sm!"
          : undefined
      }
      disabled={restarting}
    >
      <button
        type="button"
        className="inline-flex h-[var(--workspace-rail-nav-row-height)] flex-none items-center px-2.5 text-accent-strong bg-accent-soft [font:var(--weight-medium)_var(--text-label)/1_var(--sans)] whitespace-nowrap hover:not-disabled:bg-[color-mix(in_oklab,var(--accent)_20%,transparent)] [&:disabled]:cursor-default [&:disabled]:opacity-100 [&_:not(.icon-spin)>svg]:mr-1.5"
        {...CORNER.row}
        aria-label={`Restart to update to Arden ${state.version}`}
        disabled={restarting}
        onClick={() => void actOnUpdate("row")}
      >
        <BlurSwap swapKey={restarting ? row.label : "update"}>
          {restarting ? (
            <>
              <Spinner size={ICON.XS} tone="current" delay={false} className="mr-1.5" />
              {row.label}
            </>
          ) : (
            <>
              <RefreshCw size={ICON.SM} aria-hidden />
              Update
            </>
          )}
        </BlurSwap>
      </button>
    </Tooltip>
  );
}

function UpdateNotesCard({
  version,
  notes
}: {
  readonly version: string;
  readonly notes: UpdateNotes;
}) {
  return (
    <>
      <div className="release-head">
        <strong>Arden {version} is ready</strong>
        {notes.date !== undefined && <time dateTime={notes.date}>{releaseDay(notes.date)}</time>}
      </div>
      <ReleaseNotesLists notes={notes} />
      <div className="pt-2 border-t border-line text-muted [font:var(--type-meta)]">
        Click Update to restart
      </div>
    </>
  );
}
