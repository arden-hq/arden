interface AppliedFileEditWire {
  readonly type: "file_edit";
  readonly path: string;
  readonly patch: string;
  readonly truncated: boolean;
  readonly additions: number;
  readonly deletions: number;
  readonly before_revision: string;
  readonly after_revision: string;
}

const APPLIED_FILE_EDIT_FIELDS = new Set([
  "type",
  "path",
  "patch",
  "truncated",
  "additions",
  "deletions",
  "before_revision",
  "after_revision"
]);

export interface AppliedFileEdit {
  readonly type: "file_edit";
  readonly path: string;
  readonly patch: string;
  readonly truncated: boolean;
  readonly additions: number;
  readonly deletions: number;
  readonly beforeRevision: string;
  readonly afterRevision: string;
}

export function appliedFileEditFromToolResultData(data: unknown): AppliedFileEdit | undefined {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return undefined;
  if (!("applied_change" in data) || !isAppliedFileEditWire(data.applied_change)) return undefined;
  const change = data.applied_change;
  return {
    type: change.type,
    path: change.path,
    patch: change.patch,
    truncated: change.truncated,
    additions: change.additions,
    deletions: change.deletions,
    beforeRevision: change.before_revision,
    afterRevision: change.after_revision
  };
}

function isAppliedFileEditWire(value: unknown): value is AppliedFileEditWire {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  if (Object.keys(value).some((field) => !APPLIED_FILE_EDIT_FIELDS.has(field))) return false;
  return (
    "type" in value &&
    value.type === "file_edit" &&
    "path" in value &&
    typeof value.path === "string" &&
    value.path.length > 0 &&
    "patch" in value &&
    typeof value.patch === "string" &&
    value.patch.length > 0 &&
    "truncated" in value &&
    typeof value.truncated === "boolean" &&
    "additions" in value &&
    typeof value.additions === "number" &&
    Number.isSafeInteger(value.additions) &&
    value.additions >= 0 &&
    "deletions" in value &&
    typeof value.deletions === "number" &&
    Number.isSafeInteger(value.deletions) &&
    value.deletions >= 0 &&
    "before_revision" in value &&
    typeof value.before_revision === "string" &&
    value.before_revision.length > 0 &&
    "after_revision" in value &&
    typeof value.after_revision === "string" &&
    value.after_revision.length > 0
  );
}
