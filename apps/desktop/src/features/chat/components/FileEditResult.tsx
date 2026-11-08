import { useState } from "react";
import type { AppliedFileEdit } from "@/stores/applied-file-edit";
import { PanelRow, PanelRows } from "@/components/ui/PanelRows";
import { FileText } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import { fileName } from "@/lib/navigation/fileLocation";
import { FileChangeSheet, LineStat } from "@/features/chat/components/FileChangeSheet";

export function FileEditResult({ change }: { change: AppliedFileEdit }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <PanelRows
        rows={[
          <li key={change.path}>
            <PanelRow
              as="button"
              lead={<FileText aria-hidden size={ICON.SM} />}
              label={fileName(change.path)}
              title={change.path}
              meta={<LineStat add={change.additions} del={change.deletions} />}
              onClick={() => setOpen(true)}
            />
          </li>
        ]}
      />
      {open && <FileChangeSheet change={change} onClose={() => setOpen(false)} />}
    </>
  );
}
