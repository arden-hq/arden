export const CLI_TOOLS_PATH_SOURCE = { loginShell: "login_shell", process: "process" } as const;

export const CLI_TOOL_SKILL_KIND = {
  none: "none",
  installed: "installed",
  builtIn: "built_in"
} as const;

export const CLI_TOOL_SIGN_IN = {
  unknown: "unknown",
  signedIn: "signed_in",
  signedOut: "signed_out"
} as const;
