import { parsePatch } from "diff";
import { formatClock } from "@arden-hq/std/time";
import { spacePageSlug } from "@arden-hq/protocol/views";
import type { applyPageEdit, getPageHistory, previewPageEdit } from "@/api/memoryPageEdits";
import type { getPageLinks } from "@/api/memoryPageLinks";
import type { MemoryArtifactDetail, MemoryArtifactSummary } from "@/api/memoryArtifactTypes";
import { resolveMemoryPath } from "@/api/memoryPath";
import { keptWikiPage, type WikiRestoreSide } from "@/api/wiki";
import { readStoredText, writeStoredText } from "@/lib/data/storage";
import { DAY_LABELS, MONTH_LABELS } from "@/lib/format/calendarWords";
import type { WikiLinkHandlers } from "@/lib/markdown/wikilink";

export type MemoryRailMode = "files" | "notebook";
const RAIL_MODE_KEY = "arden.desktop.memory.railMode";
export const loadRailMode = (): MemoryRailMode =>
  readStoredText(RAIL_MODE_KEY) === "notebook" ? "notebook" : "files";
export const persistRailMode = (mode: MemoryRailMode): void => {
  writeStoredText(RAIL_MODE_KEY, mode);
};

export function pageEditStat(event: PageEditEvent): string {
  if (event.diff.kind !== "inline") return `+${event.diff.addedLines} −${event.diff.removedLines}`;
  let added = 0;
  let removed = 0;
  for (const f of parsePatch(event.diff.patch))
    for (const h of f.hunks)
      for (const l of h.lines) {
        if (l.startsWith("+")) added += 1;
        else if (l.startsWith("-")) removed += 1;
      }
  return `+${added} −${removed}`;
}

export function pageEditRestore(event: PageEditEvent): WikiRestoreSide | null {
  if (event.restorable.includes("before")) return "before";
  return event.restorable.includes("after") ? "after" : null;
}

export type { MemoryArtifactDetail, MemoryArtifactSummary };
export type PageEditPreview = Awaited<ReturnType<typeof previewPageEdit>>;
export type PageEditEvent = Awaited<ReturnType<typeof applyPageEdit>>["event"];
export type PageEditHistory = Awaited<ReturnType<typeof getPageHistory>>;
export type PageLinks = Awaited<ReturnType<typeof getPageLinks>>;
export type MemoryLink = PageLinks["outgoing"][number];

export interface WorkspaceDir {
  name: string;
  path: string;
  dirs: WorkspaceDir[];
  files: MemoryArtifactSummary[];
}

export const README_FILE = "README.md";
const CITE_RE = /\s*\(record:[0-9a-fA-F]{6,}(?:,\s*record:[0-9a-fA-F]{6,})*\)/g;
const RESERVED_DIRS = new Set(["raw", ".arden", ".index", ".maintenance"]);
const RESERVED_ROOT = new Set(["tooling.md"]);
const DAY_STEM = /^(\d{4})-(\d\d)-(\d\d)$/;
const STAMP_STEM = /^\d{4}-(\d\d)-(\d\d)T(\d\d)-(\d\d)$/;
const DATED_STEM = /^\d{4}-\d\d/;
const WEEKDAYS = [DAY_LABELS[6], ...DAY_LABELS.slice(0, 6)];
const NOTE_AGE_LABELS = ["Today", "Yesterday", "Previous 7 days", "Previous 30 days"] as const;
const FOLDER_LABEL: Record<string, string> = {
  areas: "Areas",
  daily: "Daily notes",
  organizations: "Organizations",
  people: "People",
  projects: "Projects",
  resources: "Resources",
  sources: "Sources"
};

export const stripCites = (s: string): string => s.replace(CITE_RE, "");

export function isNotebookResourcePath(path: string): boolean {
  const parts = path.split("/").filter(Boolean);
  return (
    parts.length > 0 &&
    parts[0] !== "changelog" &&
    !parts.some((p) => RESERVED_DIRS.has(p)) &&
    !(parts.length === 1 && parts[0] !== undefined && RESERVED_ROOT.has(parts[0]))
  );
}

export const stem = (path: string): string => (path.split("/").at(-1) ?? path).replace(/\.md$/, "");

export const parentDir = (path: string): string =>
  path.includes("/") ? path.split("/").slice(0, -1).join("/") : "";

export const isReadme = (path: string): boolean => path.split("/").at(-1) === README_FILE;

export const displayTitle = (a: Pick<MemoryArtifactSummary, "path" | "title">): string =>
  keptWikiPage(a.path)?.label ?? (a.title.trim() || stem(a.path));

export const withoutTitleDate = (title: string): string =>
  title.replace(/\s+—\s+[A-Z][a-z]+ \d{1,2}, \d{4}.*$/, "");

export const folderLabel = (name: string, spaceNames: readonly string[] = []): string =>
  FOLDER_LABEL[name] ??
  spaceNames.find((s) => spacePageSlug(s) === name) ??
  (name.charAt(0).toLocaleUpperCase() + name.slice(1)).replace(/-/g, " ");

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

function noteAgeIndex(iso: string, now: Date): number {
  const localToday = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((localToday - Date.parse(`${iso.slice(0, 10)}T00:00:00Z`)) / 86_400_000);
  if (days <= 0) return 0;
  if (days === 1) return 1;
  if (days <= 7) return 2;
  return days <= 30 ? 3 : -1;
}

export function noteDateGroup(iso: string | null | undefined, now: Date): string {
  if (!iso) return "Undated";
  const age = noteAgeIndex(iso, now);
  if (age >= 0) return NOTE_AGE_LABELS[age] ?? "Undated";
  const year = Number(iso.slice(0, 4));
  const month = MONTH_LABELS[Number(iso.slice(5, 7)) - 1] ?? "";
  return year === now.getFullYear() ? month : `${month} ${year}`;
}

export function noteCardDate(iso: string | null | undefined, now: Date): string {
  if (!iso) return "";
  const age = noteAgeIndex(iso, now);
  const at = new Date(iso);
  if (age === 0 || age === 1) return formatClock(at);
  if (age === 2) return WEEKDAYS[at.getDay()] ?? "";
  return `${MONTH_LABELS[at.getMonth()] ?? ""} ${at.getDate()}`;
}

export function filesLabel(artifact: Pick<MemoryArtifactSummary, "path" | "title">): string {
  const parent = artifact.path.split("/").at(-2) ?? "";
  const name = stem(artifact.path);
  const day = parent === "daily" ? DAY_STEM.exec(name) : null;
  if (day) {
    const d = new Date(Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3])));
    return `${WEEKDAYS[d.getUTCDay()] ?? ""}, ${MONTH_LABELS[d.getUTCMonth()] ?? ""} ${d.getUTCDate()}`;
  }
  const stamp = parent === "email" ? STAMP_STEM.exec(name) : null;
  if (stamp)
    return `${MONTH_LABELS[Number(stamp[1]) - 1] ?? ""} ${Number(stamp[2])}, ${stamp[3] ?? ""}:${stamp[4] ?? ""}`;
  return displayTitle(artifact);
}

export function filesOrder(files: readonly MemoryArtifactSummary[]): MemoryArtifactSummary[] {
  const isDated = (a: MemoryArtifactSummary) => DATED_STEM.test(stem(a.path));
  return files
    .filter((a) => !isReadme(a.path))
    .sort((a, b) => {
      const left = isDated(a);
      if (left !== isDated(b)) return left ? 1 : -1;
      return left
        ? stem(b.path).localeCompare(stem(a.path))
        : stem(a.path).localeCompare(stem(b.path));
    });
}

export const isMissingArtifactError = (error: unknown): boolean =>
  error instanceof Error && error.message.toLowerCase().includes("memory artifact not found");

function resolveWikiTarget(links: PageLinks | null, target: string) {
  if (!links || links.stale) return null;
  const keyOf = (s: string) => {
    const hash = s.indexOf("#");
    return hash < 0 ? s.trim() : `${s.slice(0, hash).trim()}#${s.slice(hash + 1).trim()}`;
  };
  const targetKey = keyOf(target);
  const matches = links.outgoing.filter((l) => keyOf(l.target) === targetKey);
  const paths = new Set(
    matches.flatMap((l) => (l.status === "resolved" && l.resolvedPath ? [l.resolvedPath] : []))
  );
  const [path] = paths;
  if (path === undefined || paths.size !== 1 || matches.some((l) => l.status !== "resolved"))
    return null;
  const hash = target.indexOf("#");
  return { path, anchor: hash < 0 ? null : target.slice(hash + 1).trim() || null };
}

export function memoryWikiHandlers(
  links: PageLinks | null,
  artifacts: readonly MemoryArtifactSummary[],
  navigateTo: (path: string, anchor: string | null) => void
): WikiLinkHandlers {
  return {
    exists: (target) => resolveWikiTarget(links, target) !== null,
    resolve: (target) => resolveWikiTarget(links, target)?.path,
    onNavigate: (target) => {
      const resolved = resolveWikiTarget(links, target);
      if (resolved) navigateTo(resolved.path, resolved.anchor);
    },
    existsInline: (target) => resolveMemoryPath(artifacts, target) !== undefined,
    onNavigateInline: (target, anchor = null) => {
      const resolved = resolveMemoryPath(artifacts, target);
      if (resolved) navigateTo(resolved.path, anchor);
    }
  };
}

const DRAFT_LIMIT = 50;
const drafts = new Map<string, string>();
const draftKey = (path: string, rev: string) => `${path}\u0000${rev}`;

export function getDraft(path: string, rev: string): string | null {
  const key = draftKey(path, rev);
  const value = drafts.get(key);
  if (value === undefined) return null;
  drafts.delete(key);
  drafts.set(key, value);
  return value;
}

export function setDraft(path: string, rev: string, content: string): void {
  const key = draftKey(path, rev);
  drafts.delete(key);
  drafts.set(key, content);
  while (drafts.size > DRAFT_LIMIT) {
    const oldest = drafts.keys().next().value;
    if (oldest == null) break;
    drafts.delete(oldest);
  }
}

export const clearDraft = (path: string, rev: string): void => {
  drafts.delete(draftKey(path, rev));
};

export function clearDraftIfMatches(path: string, rev: string, expected: string): boolean {
  const key = draftKey(path, rev);
  return drafts.get(key) === expected && drafts.delete(key);
}
