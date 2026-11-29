export const LOCAL_FILE_READ_ERROR = {
  binary: "binary",
  tooLarge: "too_large",
  missing: "missing",
  invalid: "invalid",
  permission: "permission"
} as const;
type LocalFileReadError = (typeof LOCAL_FILE_READ_ERROR)[keyof typeof LOCAL_FILE_READ_ERROR];

export type LocalFileRead =
  | { kind: "text"; content: string }
  | { kind: "directory" }
  | { kind: "error"; reason: LocalFileReadError; message: string };
