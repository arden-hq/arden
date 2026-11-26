import { useState, type ComponentProps } from "react";
import { ApprovalMailDetails } from "@/components/ui/ApprovalMail";
import { Button } from "@/components/ui/Button";
import { CardFoot } from "@/components/ui/CardParts";
import { Dialog } from "@/components/ui/Dialog";
import { mailWordsSendable } from "@/domain/approval/approvalMail";

export function ApprovalMailEditor({
  mail,
  attachments,
  editing,
  onClose
}: {
  mail: ComponentProps<typeof ApprovalMailDetails>["mail"];
  attachments: ComponentProps<typeof ApprovalMailDetails>["attachments"];
  editing: NonNullable<ComponentProps<typeof ApprovalMailDetails>["editing"]>;
  onClose: () => void;
}): React.JSX.Element {
  const [words, setWords] = useState(editing.words);
  return (
    <Dialog
      open
      onClose={onClose}
      size="md"
      header={{ title: "Edit email" }}
      footer={
        <CardFoot
          end={
            <>
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button
                variant="primary"
                disabled={!mailWordsSendable(words, mail.edit)}
                onClick={() => {
                  editing.onChange(words);
                  onClose();
                }}
              >
                Save changes
              </Button>
            </>
          }
        />
      }
    >
      <div className="approval-document approval-document--editor">
        <ApprovalMailDetails
          mail={mail}
          attachments={attachments}
          showFrom
          editing={{ ...editing, words, onChange: setWords }}
        />
      </div>
    </Dialog>
  );
}
