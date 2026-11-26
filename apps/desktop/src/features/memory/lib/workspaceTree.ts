import { formatClock } from "@arden-hq/std/time";
import type { MemoryArtifactSummary } from "@/features/memory/lib/notebookTypes";
import { spacePageSlug } from "@arden-hq/protocol/views";
import { keptWikiPage } from "@/api/wiki";
import { isNotebookResourcePath } from "@/features/memory/lib/notebookIndex";
import { MEMORY_FILE, MEMORY_FOLDER } from "@/features/memory/lib/memoryPaths";
import { DAY_LABELS, MONTH_LABELS } from "@/lib/format/calendarWords";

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

const NOTE_AGE = {
  today: "today",
  yesterday: "yesterday",
  previous7Days: "previous7Days",
  previous30Days: "previous30Days"
} as const;
type NoteAge = (typeof NOTE_AGE)[keyof typeof NOTE_AGE];

const NOTE_AGE_LABEL: Record<NoteAge, string> = {
  today: "Today",
  yesterday: "Yesterday",
  previous7Days: "Previous 7 days",
  previous30Days: "Previous 30 days"
};

function noteAge(iso: string, now: Date): NoteAge | null {
  const localToday = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const day = Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);
  const days = Math.round((localToday - day) / 86_400_000);
  if (days <= 0) return NOTE_AGE.today;
  if (days === 1) return NOTE_AGE.yesterday;
  if (days <= 7) return NOTE_AGE.previous7Days;
  if (days <= 30) return NOTE_AGE.previous30Days;
  return null;
}

export function noteDateGroup(iso: string | null | undefined, now: Date): string {
  if (!iso) return "Undated";
  const age = noteAge(iso, now);
  if (age !== null) return NOTE_AGE_LABEL[age];
  const year = Number(iso.slice(0, 4));
  const month = MONTH_LABELS[Number(iso.slice(5, 7)) - 1] ?? "";
  return year === now.getFullYear() ? month : `${month} ${year}`;
}

const WEEKDAYS = [DAY_LABELS[6], ...DAY_LABELS.slice(0, 6)];

export function noteCardDate(iso: string | null | undefined, now: Date): string {
  if (!iso) return "";
  const age = noteAge(iso, now);
  const at = new Date(iso);
  if (age === NOTE_AGE.today || age === NOTE_AGE.yesterday) {
    return formatClock(at);
  }
  if (age === NOTE_AGE.previous7Days) return WEEKDAYS[at.getDay()] ?? "";
  return `${MONTH_LABELS[at.getMonth()] ?? ""} ${at.getDate()}`;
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
  return path.split("/").at(-1) === MEMORY_FILE.readme;
}

const DAY_STEM = /^(\d{4})-(\d\d)-(\d\d)$/;
const STAMP_STEM = /^\d{4}-(\d\d)-(\d\d)T(\d\d)-(\d\d)$/;

export function filesLabel(artifact: Pick<MemoryArtifactSummary, "path" | "title">): string {
  const parent = artifact.path.split("/").at(-2) ?? "";
  const name = stem(artifact.path);
  const day = parent === MEMORY_FOLDER.daily ? DAY_STEM.exec(name) : null;
  if (day) {
    const date = new Date(Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3])));
    return `${WEEKDAYS[date.getUTCDay()] ?? ""}, ${MONTH_LABELS[date.getUTCMonth()] ?? ""} ${date.getUTCDate()}`;
  }
  const stamp = parent === MEMORY_FOLDER.email ? STAMP_STEM.exec(name) : null;
  if (stamp)
    return `${MONTH_LABELS[Number(stamp[1]) - 1] ?? ""} ${Number(stamp[2])}, ${stamp[3] ?? ""}:${stamp[4] ?? ""}`;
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
