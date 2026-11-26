import type { ReactNode, Ref } from "react";
import { File01, Folder } from "@/components/icons";
import { Chip } from "@/components/ui/Chip";
import { PermissionRecovery } from "@/components/permissions/PermissionRecovery";
import { useLocalFileOpener } from "@/components/domain/localFileOpener";
import { fileItems } from "@/actions/localFiles";
import { useNativeMenu } from "@/lib/menu/nativeContextMenu";
import { ICON } from "@/lib/theme/icons";

export function AttachedFileChip({
  name,
  path,
  directory,
  trailing,
  onClick,
  ref,
  ...aria
}: {
  name: string;
  path: string;
  directory: boolean;
  trailing?: ReactNode;
  onClick: () => void;
  ref?: Ref<HTMLButtonElement> | undefined;
  "aria-label"?: string | undefined;
}): React.JSX.Element {
  const Glyph = directory ? Folder : File01;
  return (
    <Chip
      {...(ref === undefined ? {} : { ref })}
      variant="filled"
      aria-pressed={undefined}
      leading={<Glyph size={ICON.SM} aria-hidden />}
      trailing={trailing}
      onClick={onClick}
      title={path}
      data-attached-file={path}
      {...aria}
    >
      <span className="max-w-[24ch] truncate">{name}</span>
    </Chip>
  );
}

export function SentFileChip({
  name,
  path,
  directory
}: {
  name: string;
  path: string;
  directory: boolean;
}): React.JSX.Element {
  const { recovering, retry, open, dismiss } = useLocalFileOpener(path, name);
  const menuRef = useNativeMenu<HTMLButtonElement>(() => fileItems(path, open));
  return (
    <>
      <AttachedFileChip
        ref={menuRef}
        name={name}
        path={path}
        directory={directory}
        onClick={open}
      />
      {recovering && <PermissionRecovery onRetry={retry} onDismiss={dismiss} />}
    </>
  );
}
