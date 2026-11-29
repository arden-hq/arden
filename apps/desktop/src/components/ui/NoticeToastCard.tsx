import { toast as sonner } from "sonner";
import { ToastLayout } from "@/components/layout/ToastLayout";
import { Button } from "@/components/ui/Button";
import { CopyButton } from "@/components/ui/CopyButton";
import { X } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";

export interface Notice {
  title: string;
  detail?: string;
  status?: { word: string; tone: "success" | "warning" | "danger" | "info" };
  action?: { label: string; onClick: () => void } | { label: string; copy: string };
}

export function NoticeToastCard({
  id,
  notice
}: {
  id: string | number;
  notice: Notice;
}): React.JSX.Element {
  const action = notice.action;
  const labelled = action && "onClick" in action ? action : undefined;
  return (
    <ToastLayout
      tone={notice.status?.tone ?? "info"}
      title={notice.title}
      detail={notice.detail}
      status={notice.status?.word}
      actions={
        labelled
          ? {
              kind: "flow",
              controls: (
                <>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      labelled.onClick();
                      sonner.dismiss(id);
                    }}
                  >
                    {labelled.label}
                  </Button>
                  <DismissButton id={id} reveal />
                </>
              )
            }
          : {
              kind: "lane",
              controls: (
                <>
                  {action && "copy" in action && (
                    <CopyButton
                      size="2xs"
                      tone="faint"
                      label={action.label}
                      text={action.copy}
                      glyphSize={ICON.XS}
                      className="arden-toast__close"
                    />
                  )}
                  <DismissButton id={id} />
                </>
              )
            }
      }
    />
  );
}

function DismissButton({ id, reveal }: { id: string | number; reveal?: boolean }) {
  return (
    <Button
      iconOnly
      size="2xs"
      iconTone="faint"
      aria-label="Dismiss notification"
      onClick={() => sonner.dismiss(id)}
      data-reveal={reveal ? "" : undefined}
      className="arden-toast__close"
    >
      <X size={ICON.XS} />
    </Button>
  );
}
