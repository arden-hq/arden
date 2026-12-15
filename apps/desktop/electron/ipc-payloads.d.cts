export type ServiceReason =
  | "start_failed"
  | "start_timeout"
  | "crashed"
  | "storage_failed"
  | "data_newer"
  | "schema_convert_failed"
  | "incompatible_daemon";

export type ServiceStatus = "starting" | "draining" | "restarting" | "ready" | "failed" | "stopped";

export interface ServiceMigration {
  readonly step: number;
  readonly total: number;
  readonly name: string;
}

export interface ServiceState {
  readonly revision: number;
  readonly status: ServiceStatus;
  readonly reason: ServiceReason | null;
  readonly detail: string | null;
  readonly restartAttempt: number;
  readonly suspended: boolean;
  readonly migration: ServiceMigration | null;
}

export type GoAction =
  | { readonly kind: "space"; readonly key: string }
  | { readonly kind: "place"; readonly place: "automations" | "memory" }
  | { readonly kind: "back" }
  | { readonly kind: "forward" };

export type SystemPermissionId =
  | "files"
  | "fullDiskAccess"
  | "screenRecording"
  | "notifications"
  | "location"
  | "microphone";

export type SystemPermissionStatus =
  | "unknown"
  | "unavailable"
  | "granted"
  | "denied"
  | "notDetermined";

export type GuardedFolderId = "desktop" | "documents" | "downloads";

export type GuardedFolderStatus = "granted" | "denied" | "notDetermined" | "asking" | "missing";

export type PrivacySettingsStyle = "classic" | "rebuilt";
