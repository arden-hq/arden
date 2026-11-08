import { fileName, splitFilePath } from "@/lib/navigation/fileLocation";

export function PathTitle({ path, name }: { path: string; name?: string | undefined }) {
  const folder = splitFilePath(path).directory.replace(/[\\/]+$/, "") || undefined;
  return (
    <span title={path}>
      {name ?? fileName(path)}
      {folder && <span className="ml-2 font-normal text-muted">{folder}</span>}
    </span>
  );
}
