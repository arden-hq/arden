import type {
  GuardedFolderId,
  GuardedFolderStatus,
  SystemPermissionId,
  SystemPermissionStatus
} from "../../../electron/ipc-payloads.cjs";

export type { GuardedFolderId, SystemPermissionId } from "../../../electron/ipc-payloads.cjs";

const PERMISSION_ID_LIST: Record<SystemPermissionId, true> = {
  files: true,
  fullDiskAccess: true,
  screenRecording: true,
  notifications: true,
  location: true,
  microphone: true
};
const PERMISSION_STATUS_LIST: Record<SystemPermissionStatus, true> = {
  unknown: true,
  unavailable: true,
  granted: true,
  denied: true,
  notDetermined: true
};
const FOLDER_ID_LIST: Record<GuardedFolderId, true> = {
  desktop: true,
  documents: true,
  downloads: true
};
const FOLDER_STATUS_LIST: Record<GuardedFolderStatus, true> = {
  granted: true,
  denied: true,
  notDetermined: true,
  asking: true,
  missing: true
};
const PERMISSION_IDS: ReadonlySet<unknown> = new Set(Object.keys(PERMISSION_ID_LIST));
const PERMISSION_STATUSES: ReadonlySet<unknown> = new Set(Object.keys(PERMISSION_STATUS_LIST));
const FOLDER_IDS: ReadonlySet<unknown> = new Set(Object.keys(FOLDER_ID_LIST));
const FOLDER_STATUSES: ReadonlySet<unknown> = new Set(Object.keys(FOLDER_STATUS_LIST));
const SYSTEM_PERMISSION_OWNER_KIND = {
  packaged: "packaged",
  development: "development",
  unavailable: "unavailable"
} as const;
const SYSTEM_PERMISSION_REOPEN = {
  fullDiskAccess: "fullDiskAccess",
  screenRecording: "screenRecording"
} as const satisfies Record<string, SystemPermissionId>;
type SystemPermissionReopen =
  (typeof SYSTEM_PERMISSION_REOPEN)[keyof typeof SYSTEM_PERMISSION_REOPEN];
export type SystemPermissionSnapshot = {
  owner:
    | {
        kind:
          | typeof SYSTEM_PERMISSION_OWNER_KIND.packaged
          | typeof SYSTEM_PERMISSION_OWNER_KIND.development;
        name: string;
        bundlePath: string;
      }
    | { kind: typeof SYSTEM_PERMISSION_OWNER_KIND.unavailable; name: string };
  permissions: { id: SystemPermissionId; status: SystemPermissionStatus }[];
  folders: { id: GuardedFolderId; path: string; status: GuardedFolderStatus }[];
  reopen: SystemPermissionReopen[];
  helper: SystemPermissionSnapshotHelper;
};

export const SYSTEM_PERMISSION_SNAPSHOT_HELPER = {
  closed: "closed",
  positioned: "positioned",
  following: "following"
} as const;
type SystemPermissionSnapshotHelper =
  (typeof SYSTEM_PERMISSION_SNAPSHOT_HELPER)[keyof typeof SYSTEM_PERMISSION_SNAPSHOT_HELPER];

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function parseSystemPermissions(value: unknown): SystemPermissionSnapshot {
  if (
    !record(value) ||
    !record(value.owner) ||
    typeof value.owner.name !== "string" ||
    !["closed", "positioned", "following"].includes(String(value.helper)) ||
    !Array.isArray(value.permissions) ||
    !Array.isArray(value.folders) ||
    !Array.isArray(value.reopen) ||
    value.permissions.length !== PERMISSION_IDS.size
  ) {
    throw new Error("Invalid system permission response");
  }
  const owner = value.owner;
  if (
    owner.kind !== SYSTEM_PERMISSION_OWNER_KIND.unavailable &&
    ((owner.kind !== SYSTEM_PERMISSION_OWNER_KIND.packaged &&
      owner.kind !== SYSTEM_PERMISSION_OWNER_KIND.development) ||
      typeof owner.bundlePath !== "string")
  )
    throw new Error("Invalid permission owner");
  const permissions = value.permissions.map((item: unknown) => {
    if (!record(item) || !PERMISSION_IDS.has(item.id) || !PERMISSION_STATUSES.has(item.status)) {
      throw new Error("Invalid permission status");
    }
    return { id: item.id, status: item.status };
  });
  if (new Set(permissions.map((item) => item.id)).size !== PERMISSION_IDS.size)
    throw new Error("Duplicate permission");
  const folders: readonly unknown[] = value.folders;
  for (const item of folders) {
    if (
      !record(item) ||
      !FOLDER_IDS.has(item.id) ||
      !FOLDER_STATUSES.has(item.status) ||
      typeof item.path !== "string"
    )
      throw new Error("Invalid folder status");
  }
  const reopen: readonly unknown[] = value.reopen;
  for (const id of reopen) {
    if (
      id !== SYSTEM_PERMISSION_REOPEN.fullDiskAccess &&
      id !== SYSTEM_PERMISSION_REOPEN.screenRecording
    )
      throw new Error("Invalid reopen");
  }
  return value as SystemPermissionSnapshot;
}

export class LocalFilePermissionError extends Error {}
