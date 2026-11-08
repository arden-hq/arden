/** The shapes main sends the renderer, declared once. Main types its JSDoc
 *  from here (`import("./ipc-payloads.cjs")`) and the renderer imports the
 *  same names, so a field or a word added on one side is a type error on the
 *  other. */

/** Why the local service is not ready. `data_newer`: a newer Arden already
 *  opened this data; `detail` names the version to install.
 *  `schema_convert_failed`: updating the data to this version failed and was
 *  rolled back, leaving it unchanged. */
export type ServiceReason =
  | "start_failed"
  | "start_timeout"
  | "crashed"
  | "storage_failed"
  | "data_newer"
  | "schema_convert_failed"
  | "incompatible_daemon";

export type ServiceStatus = "starting" | "draining" | "restarting" | "ready" | "failed" | "stopped";

/** The data migration a start is running, `step` of `total`. */
export interface ServiceMigration {
  readonly step: number;
  readonly total: number;
  /** The migration's own name, for Technical details only. */
  readonly name: string;
}

export interface ServiceState {
  readonly revision: number;
  /** `draining`: an intentional restart has closed admission — new requests
   *  are refused — while the running generation finishes and the streams
   *  already open to it stay open. `restarting` follows once it has exited. */
  readonly status: ServiceStatus;
  readonly reason: ServiceReason | null;
  /** The failure's own words (a daemon message or its last stderr line),
   *  redacted in main and at most 500 characters; null when there is none. */
  readonly detail: string | null;
  /** Which of the supervisor's restart tries this is (0 when none). */
  readonly restartAttempt: number;
  readonly suspended: boolean;
  /** Null when no migration runs. */
  readonly migration: ServiceMigration | null;
}

/** Where a Go menu item goes. */
export type GoAction =
  | { readonly kind: "home" }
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

/** `unknown`: macOS never tells apps (Files, Full Disk Access), Electron can't
 *  read it (Location), or the native query failed. Notifications, Screen
 *  Recording and Microphone report their current state. */
export type SystemPermissionStatus =
  | "unknown"
  | "unavailable"
  | "granted"
  | "denied"
  | "notDetermined";

/** A home folder macOS guards under Files & Folders. */
export type GuardedFolderId = "desktop" | "documents" | "downloads";

/** `notDetermined`: macOS hasn't asked; `asking`: its prompt is up now; `missing`: no such folder. */
export type GuardedFolderStatus = "granted" | "denied" | "notDetermined" | "asking" | "missing";
