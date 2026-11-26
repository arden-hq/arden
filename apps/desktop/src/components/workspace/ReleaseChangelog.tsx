import { useState, type RefObject } from "react";
import "@/components/layout/navigation.css";
import { ReleaseNotesLists } from "@/components/domain/ReleaseNotesLists";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { Disclosure } from "@/components/ui/Disclosure";
import { ROW_LIST_HAIRLINES } from "@/components/ui/ListRow";
import { releaseDay, type ReleaseNotes } from "@/lib/desktop/whatsNew";

export function ReleaseChangelog({
  open,
  onClose,
  anchor,
  history,
  installed,
  dismissGroup
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly anchor: RefObject<HTMLElement | null>;
  readonly history: readonly ReleaseNotes[];
  readonly installed: string;
  readonly dismissGroup: string;
}): React.JSX.Element {
  return (
    <AnchoredPopover
      open={open}
      onClose={onClose}
      anchor={anchor}
      side="inline"
      role="dialog"
      size="md"
      title="What’s new"
      cap="24.5rem"
      dismissGroup={dismissGroup}
    >
      <div className={ROW_LIST_HAIRLINES}>
        {history.map((notes) => (
          <ReleaseDisclosure
            key={notes.version}
            notes={notes}
            installed={notes.version === installed}
          />
        ))}
      </div>
    </AnchoredPopover>
  );
}

function ReleaseDisclosure({
  notes,
  installed
}: {
  readonly notes: ReleaseNotes;
  readonly installed: boolean;
}) {
  const [expanded, setExpanded] = useState(installed);
  const day = releaseDay(notes.date);
  return (
    <section data-row-group="">
      <Disclosure
        density="regular"
        label={notes.version}
        meta={<time dateTime={notes.date}>{installed ? `Installed, ${day}` : day}</time>}
        open={expanded}
        onOpenChange={setExpanded}
        bodyClassName="release-changelog__notes"
      >
        <ReleaseNotesLists notes={notes} />
      </Disclosure>
    </section>
  );
}
