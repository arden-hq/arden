import { formatClock } from "@arden-hq/std/time";
import type { MemoryArtifactSummary } from "@/features/memory/lib/notebookTypes";
import { spacePageSlug } from "@arden-hq/protocol/views";
import { keptWikiPage } from "@/api/wiki";
import { isNotebookResourcePath } from "@/features/memory/lib/notebookIndex";

export interface WorkspaceDir {
  name: string;
  path: string;
  dirs: WorkspaceDir[];
  files: MemoryArtifactSummary[];
}

export function stem(path: string): string {
  const leaf = path.split("/").at(-1) ?? path;
  return leaf.replace(/\.md$/, "");
}

export function displayTitle(artifact: Pick<MemoryArtifactSummary, "path" | "title">): string {
  return keptWikiPage(artifact.path)?.label ?? (artifact.title.trim() || stem(artifact.path));
}

function parentDir(path: string): string {
  const parts = path.split("/");
  return parts.length > 1 ? parts.slice(0, -1).join("/") : "";
}

export function buildWorkspaceTree(
  artifacts: MemoryArtifactSummary[],
  extraDirectories: readonly string[] = []
): WorkspaceDir {
  const root: WorkspaceDir = { name: "", path: "", dirs: [], files: [] };
  const byPath = new Map<string, WorkspaceDir>([["", root]]);
  const ensureDir = (key: string): WorkspaceDir => {
    const existing = byPath.get(key);
    if (existing) return existing;
    const trimmed = key.replace(/\/$/, "");
    const parts = trimmed.split("/");
    const parent = ensureDir(parts.length > 1 ? `${parts.slice(0, -1).join("/")}/` : "");
    const dir: WorkspaceDir = {
      name: trimmed.slice(trimmed.lastIndexOf("/") + 1),
      path: key,
      dirs: [],
      files: []
    };
    parent.dirs.push(dir);
    byPath.set(key, dir);
    return dir;
  };
  for (const raw of extraDirectories) {
    const key = raw.endsWith("/") ? raw : `${raw}/`;
    if (isNotebookResourcePath(key.replace(/\/$/, ""))) ensureDir(key);
  }
  for (const artifact of artifacts) {
    if (!isNotebookResourcePath(artifact.path)) continue;
    const parent = parentDir(artifact.path);
    ensureDir(parent ? `${parent}/` : "").files.push(artifact);
  }
  const sortDirs = (dir: WorkspaceDir) => {
    dir.dirs.sort((a, b) => a.name.localeCompare(b.name));
    dir.dirs.forEach(sortDirs);
  };
  sortDirs(root);
  return root;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function noteDateGroup(iso: string | null | undefined, now: Date): string {
  if (!iso) return "Undated";
  const localToday = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const day = Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);
  const days = Math.round((localToday - day) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days <= 7) return "Previous 7 days";
  if (days <= 30) return "Previous 30 days";
  const year = Number(iso.slice(0, 4));
  const month = MONTHS[Number(iso.slice(5, 7)) - 1] ?? "";
  return year === now.getFullYear() ? month : `${month} ${year}`;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function noteCardDate(iso: string | null | undefined, now: Date): string {
  if (!iso) return "";
  const group = noteDateGroup(iso, now);
  const at = new Date(iso);
  if (group === "Today" || group === "Yesterday") {
    return formatClock(at);
  }
  if (group === "Previous 7 days") return WEEKDAYS[at.getDay()] ?? "";
  return `${MONTHS[at.getMonth()] ?? ""} ${at.getDate()}`;
}

export function withoutTitleDate(title: string): string {
  return title.replace(/\s+—\s+[A-Z][a-z]+ \d{1,2}, \d{4}.*$/, "");
}

const FOLDER_LABEL: Record<string, string> = {
  areas: "Areas",
  daily: "Daily notes",
  organizations: "Organizations",
  people: "People",
  projects: "Projects",
  resources: "Resources",
  sources: "Sources"
};

export function folderLabel(name: string, spaceNames: readonly string[] = []): string {
  return (
    FOLDER_LABEL[name] ??
    spaceNames.find((space) => spacePageSlug(space) === name) ??
    (name.charAt(0).toLocaleUpperCase() + name.slice(1)).replace(/-/g, " ")
  );
}

export function isReadme(path: string): boolean {
  return path.split("/").at(-1) === "README.md";
}

const DAY_STEM = /^(\d{4})-(\d\d)-(\d\d)$/;
const STAMP_STEM = /^\d{4}-(\d\d)-(\d\d)T(\d\d)-(\d\d)$/;

export function filesLabel(artifact: Pick<MemoryArtifactSummary, "path" | "title">): string {
  const parent = artifact.path.split("/").at(-2) ?? "";
  const name = stem(artifact.path);
  const day = parent === "daily" ? DAY_STEM.exec(name) : null;
  if (day) {
    const date = new Date(Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3])));
    return `${WEEKDAYS[date.getUTCDay()] ?? ""}, ${MONTHS[date.getUTCMonth()] ?? ""} ${date.getUTCDate()}`;
  }
  const stamp = parent === "email" ? STAMP_STEM.exec(name) : null;
  if (stamp)
    return `${MONTHS[Number(stamp[1]) - 1] ?? ""} ${Number(stamp[2])}, ${stamp[3] ?? ""}:${stamp[4] ?? ""}`;
  return displayTitle(artifact);
}

const DATED_STEM = /^\d{4}-\d\d/;

export function filesOrder(files: readonly MemoryArtifactSummary[]): MemoryArtifactSummary[] {
  const dated = (artifact: MemoryArtifactSummary) => DATED_STEM.test(stem(artifact.path));
  return files
    .filter((artifact) => !isReadme(artifact.path))
    .sort((a, b) => {
      const left = dated(a);
      const right = dated(b);
      if (left !== right) return left ? 1 : -1;
      return left
        ? stem(b.path).localeCompare(stem(a.path))
        : stem(a.path).localeCompare(stem(b.path));
    });
}
