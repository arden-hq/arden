import "@/components/layout/app-menu.css";
import { Spinner } from "@/components/ui/Spinner";
import { ICON } from "@/lib/theme/icons";
import { RefreshCw } from "@/components/icons";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Tooltip } from "@/components/ui/Tooltip";
import { ReleaseNotesLists } from "@/components/domain/ReleaseNotesLists";
import { actOnUpdate, useUpdateState } from "@/lib/desktop/appUpdate";
import { releaseDay, type UpdateNotes } from "@/lib/desktop/whatsNew";
import { CORNER } from "@/components/layout/corners";
import { UPDATE_STATE_KIND } from "@/lib/desktop/bridgeValues";

export function UpdatePill(): React.JSX.Element | null {
  const { state, row } = useUpdateState();
  if (state.kind !== UPDATE_STATE_KIND.ready && state.kind !== UPDATE_STATE_KIND.restarting)
    return null;
  const restarting = state.kind === UPDATE_STATE_KIND.restarting;
  const notes = state.kind === UPDATE_STATE_KIND.ready ? state.notes : undefined;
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
      className={hasNotes ? "update-notes-card" : undefined}
      disabled={restarting}
    >
      <button
        type="button"
        className="update-pill"
        {...CORNER.row}
        aria-label={`Restart to update to Arden ${state.version}`}
        disabled={restarting}
        onClick={() => void actOnUpdate("row")}
      >
        <BlurSwap swapKey={restarting ? row.label : "update"}>
          {restarting ? (
            <>
              <Spinner size={ICON.XS} tone="current" delay={false} className="update-pill__spin" />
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
      <div className="update-notes-card__hint">Click Update to restart</div>
    </>
  );
}
