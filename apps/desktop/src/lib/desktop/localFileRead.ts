export const LOCAL_FILE_READ_KIND = {
  text: "text",
  directory: "directory",
  error: "error"
} as const;

export const LOCAL_FILE_READ_ERROR = {
  binary: "binary",
  tooLarge: "too_large",
  missing: "missing",
  invalid: "invalid",
  permission: "permission"
} as const;
type LocalFileReadError = (typeof LOCAL_FILE_READ_ERROR)[keyof typeof LOCAL_FILE_READ_ERROR];

export type LocalFileRead =
  | { kind: typeof LOCAL_FILE_READ_KIND.text; content: string }
  | { kind: typeof LOCAL_FILE_READ_KIND.directory }
  | { kind: typeof LOCAL_FILE_READ_KIND.error; reason: LocalFileReadError; message: string };
