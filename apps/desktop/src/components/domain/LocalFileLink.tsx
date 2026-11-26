import { fileName } from "@/lib/navigation/fileLocation";
import { PermissionRecovery } from "@/components/permissions/PermissionRecovery";
import type { ReactNode } from "react";
import clsx from "clsx";
import { FileText } from "@/components/icons";
import { DestinationLinkLabel } from "./DestinationLinkLabel";
import { useLocalFileOpener } from "@/components/domain/localFileOpener";
import { Tooltip } from "@/components/ui/Tooltip";
import { useTruncatedWithin } from "@/hooks/useTruncated";

export function LocalFileLink({
  path,
  href,
  className,
  title,
  children
}: {
  path: string;
  href: string;
  className?: string | undefined;
  title?: string | undefined;
  children: ReactNode;
}): React.JSX.Element {
  const label = typeof children === "string" ? children : fileName(path);
  const { failure, recovering, retry, open, dismiss } = useLocalFileOpener(path, label);
  const [labelRef, wholeLabel] = useTruncatedWithin<HTMLAnchorElement>(children);

  return (
    <>
      <Tooltip
        label={failure?.message ?? wholeLabel ?? title ?? ""}
        disabled={!failure && wholeLabel === null && !title}
      >
        <a
          ref={labelRef}
          href={href}
          className={clsx(
            "wikilink",
            "destination-link",
            failure && "wikilink--unresolved",
            className
          )}
          data-local-file-path={path}
          data-local-file-unavailable={failure ? "true" : undefined}
          onClick={(event) => {
            event.preventDefault();
            open();
          }}
        >
          <DestinationLinkLabel icon={<FileText />}>{children}</DestinationLinkLabel>
        </a>
      </Tooltip>
      {recovering && <PermissionRecovery onRetry={retry} onDismiss={dismiss} />}
    </>
  );
}
