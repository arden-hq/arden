import { clipLine } from "@arden-hq/std/text";
import { fileName } from "@/lib/navigation/fileLocation";
import {
  STEP_ICON,
  TOOL_GROUP,
  TOOL_GROUP_WORDS,
  TOOL_META,
  TOOL_NOUN,
  VIEWED_TOOL,
  type StepIconKey,
  type ToolMeta,
  type ToolNaming,
  type ToolNoun,
  type VerbPhrase,
  type ViewedTool
} from "@arden-hq/protocol/views";

export type { StepIconKey };

export function toolMeta(kind: string | undefined): ToolMeta | undefined {
  return kind ? TOOL_META[kind.toLowerCase()] : undefined;
}

function toolNoun(kind: string): ToolNoun | null {
  const words = TOOL_GROUP_WORDS[kind.toLowerCase()];
  return words?.kind === TOOL_GROUP.noun ? words.noun : null;
}

const PREFIX_ICON: ReadonlyArray<readonly [RegExp, StepIconKey]> = [
  [/^slack_/, "slack"],
  [/^calendar_/, "calendar"],
  [/^wiki_/, "book"],
  [/^web_/, "globe"],
  [/^email_/, "mail"],
  [/^session_/, "history"],
  [/^automation_|^loop_|cron/, "clock"],
  [/^skill_/, "wrench"],
  [/notif/, "bell"],
  [/^todo_|^focus_|^directives_/, "list"],
  [/^computer_/, "app"],
  [/^browser_/, "browser"]
];

const VERB_RULES: ReadonlyArray<readonly [RegExp, string, StepIconKey]> = [
  [/\bsearch\b|\bgrep\b|\bfind\b/, "Searched", "search"],
  [/\bfetch\b|\bcurl\b|\bhttp\b|\bget\b/, "Fetched", "globe"],
  [/\bread\b|\bcat\b|\bview\b/, "Read", "file"],
  [/\bwrite\b|\bcreate\b|\bsave\b/, "Wrote", "file-plus"],
  [/\bedit\b|\breplace\b|\bpatch\b|\bupdate\b/, "Edited", "edit"],
  [/\blist\b|\bls\b/, "Listed", "folder"],
  [/\brun\b|\bexec\b|\bbash\b/, "Ran", "terminal"]
];

function humanize(s: string | null): string | null {
  if (!s) return null;
  const spaced = s
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[._-]+/g, " ")
    .trim();
  if (!spaced) return null;
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

export function iconKeyForText(text: string): StepIconKey | null {
  const norm = text.toLowerCase();
  if (/\b(mail|inbox|email|thread)\b/.test(norm)) return "mail";
  if (/\b(transcript|session|history)\b/.test(norm)) return "history";
  return VERB_RULES.find(([re]) => re.test(norm))?.[2] ?? null;
}

function toolMetaFor(toolName: string | undefined): {
  meta: ToolMeta | undefined;
  prefixIcon: StepIconKey | undefined;
  heuristic: (typeof VERB_RULES)[number] | undefined;
} {
  const name = (toolName ?? "").toLowerCase();
  const norm = name.replace(/[^a-z0-9]+/g, " ").trim();
  return {
    meta: TOOL_META[name],
    prefixIcon: PREFIX_ICON.find(([re]) => re.test(name))?.[1],
    heuristic: VERB_RULES.find(([re]) => re.test(norm))
  };
}

function iconFrom(lookup: ReturnType<typeof toolMetaFor>): StepIconKey {
  return lookup.meta?.icon ?? lookup.prefixIcon ?? lookup.heuristic?.[2] ?? "dot";
}

function toolKindLabel(tool: ToolNaming): {
  verb: string;
  iconKey: StepIconKey;
  noun: string | null;
} {
  const lookup = toolMetaFor(tool.name);
  return {
    verb:
      lookup.meta?.verb ??
      humanize(tool.displayName) ??
      lookup.heuristic?.[1] ??
      humanize(tool.name) ??
      "Tool",
    iconKey: iconFrom(lookup),
    noun: toolNoun(tool.name)
  };
}

export function iconKeyForToolName(toolName: string | undefined): StepIconKey {
  return iconFrom(toolMetaFor(toolName));
}

const WAITING_VERB = {
  Added: "Add",
  Archived: "Archive",
  Changed: "Change",
  Checked: "Check",
  Closed: "Close",
  Commented: "Comment",
  Completed: "Complete",
  Connected: "Connect",
  Created: "Create",
  Deleted: "Delete",
  Downloaded: "Download",
  Edited: "Edit",
  Exported: "Export",
  Fetched: "Fetch",
  Finished: "Finish",
  Followed: "Follow",
  Forwarded: "Forward",
  Found: "Find",
  Imported: "Import",
  Installed: "Install",
  Listed: "List",
  Loaded: "Load",
  Looked: "Look",
  Marked: "Mark",
  Messaged: "Message",
  Moved: "Move",
  Notified: "Notify",
  Opened: "Open",
  Posted: "Post",
  Proposed: "Propose",
  Published: "Publish",
  Ran: "Run",
  Read: "Read",
  Recorded: "Record",
  Removed: "Remove",
  Renamed: "Rename",
  Replied: "Reply",
  Reported: "Report",
  Restored: "Restore",
  Retried: "Retry",
  Returned: "Return",
  Reviewed: "Review",
  Saved: "Save",
  Scheduled: "Schedule",
  Searched: "Search",
  Sent: "Send",
  Set: "Set",
  Showed: "Show",
  Started: "Start",
  Stopped: "Stop",
  Took: "Take",
  Undid: "Undo",
  Updated: "Update",
  Uploaded: "Upload",
  Used: "Use",
  Waited: "Wait",
  Worked: "Work",
  Wrote: "Write"
} as const satisfies Readonly<Record<string, string>>;

type PastVerb = keyof typeof WAITING_VERB & VerbPhrase;

const DOUBLED_RUNNING: Partial<Record<PastVerb, string>> = {
  Ran: "Running",
  Set: "Setting",
  Stopped: "Stopping"
};

function runningForm(head: PastVerb, waiting: string): string {
  const irregular = DOUBLED_RUNNING[head];
  if (irregular !== undefined) return irregular;
  return waiting.endsWith("e") ? `${waiting.slice(0, -1)}ing` : `${waiting}ing`;
}

function verbIn(verb: string, state: "waiting" | "running"): string {
  const space = verb.indexOf(" ");
  const head = space < 0 ? verb : verb.slice(0, space);
  if (!isPastVerb(head)) return verb;
  const waiting = WAITING_VERB[head];
  const form = state === "waiting" ? waiting : runningForm(head, waiting);
  return space < 0 ? form : `${form}${verb.slice(space)}`;
}

const isPastVerb = (word: string): word is PastVerb => Object.hasOwn(WAITING_VERB, word);

export function waitingVerb(verb: string): string {
  return verbIn(verb, "waiting");
}

export function runningVerb(verb: string): string {
  return verbIn(verb, "running");
}

export interface CallWordsInput extends ToolNaming {
  readonly args: Readonly<Record<string, unknown>> | null;
  readonly icon: string | null;
  readonly noun: string | null;
}

export function callKindWords(call: CallWordsInput): {
  verb: string;
  iconKey: StepIconKey;
  noun: string | null;
} {
  const page = webPageAction(call);
  if (page !== undefined) return { verb: page, iconKey: STEP_ICON.globe, noun: TOOL_NOUN.page };
  if (readsSavedOutput(call)) return { verb: "Read the full output", iconKey: "file", noun: null };
  const base = toolKindLabel(call);
  return {
    verb: base.verb,
    iconKey: asIconKey(call.icon) ?? base.iconKey,
    noun: call.noun ?? base.noun
  };
}

const CALL_SUBJECT = { path: "path", code: "code", url: "url", text: "text" } as const;
export type CallSubjectKind = (typeof CALL_SUBJECT)[keyof typeof CALL_SUBJECT];

export interface CallSubject {
  readonly kind: CallSubjectKind;
  readonly value: string;
}

export function callSubject(call: CallWordsInput, max: number): CallSubject | null {
  const name = call.name.toLowerCase();
  if (SCRIPT_TOOLS.has(name) || TOOL_ID_ARGS.has(name)) return null;
  if (readsSavedOutput(call)) {
    const grep = call.args?.grep;
    if (typeof grep === "string" && grep.trim())
      return { kind: "text", value: clipLine(grep, max) };
    const offset = call.args?.offset;
    if (typeof offset === "number" && Number.isInteger(offset) && offset >= 1) {
      return { kind: "text", value: clipLine(`From line ${offset}`, max) };
    }
    return null;
  }
  if (name === VIEWED_TOOL.artifact_save) {
    const saved = savedArtifactDetail(call.args, max);
    return saved === null ? null : { kind: "text", value: saved };
  }
  return subjectFromArgs(call.args, max);
}

const SCRIPT_TOOLS: ReadonlySet<string> = new Set<ViewedTool>([
  VIEWED_TOOL.code_mode,
  VIEWED_TOOL.code_mode_phase
]);

const TOOL_ID_ARGS: ReadonlySet<string> = new Set<ViewedTool>([
  VIEWED_TOOL.tool_search,
  VIEWED_TOOL.load_tools
]);

const DETAIL_KEYS = [
  "path",
  "file_path",
  "filename",
  "file",
  "query",
  "q",
  "command",
  "cmd",
  "url",
  "pattern",
  "name",
  "tools",
  "prompt",
  "task",
  "channel",
  "id"
] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isInternalValue(value: string): boolean {
  const text = value.trim();
  return UUID.test(text) || text.startsWith("arden:") || /(^|\/)\.arden(\/|$)/.test(text);
}

const SUBJECT_KIND: Readonly<Record<string, CallSubjectKind>> = {
  path: "path",
  file_path: "path",
  filename: "path",
  file: "path",
  command: "code",
  cmd: "code",
  url: "url"
};

function clipSubject(kind: CallSubjectKind, text: string, max: number): string {
  if (kind !== CALL_SUBJECT.path) return clipLine(text, max);
  return text.trim().replace(/\s+/g, " ");
}

function subjectFromArgs(args: CallWordsInput["args"], max: number): CallSubject | null {
  if (!args) return null;
  for (const key of DETAIL_KEYS) {
    const kind = SUBJECT_KIND[key] ?? "text";
    const value = args[key];
    if (typeof value === "string" && value.trim()) {
      if (isInternalValue(value)) continue;
      return { kind, value: clipSubject(kind, value, max) };
    }
    if (
      Array.isArray(value) &&
      value.length > 0 &&
      value.every((item) => typeof item === "string")
    ) {
      const shown = value.filter((item) => !isInternalValue(item));
      if (shown.length > 0) return { kind, value: clipSubject(kind, shown.join(", "), max) };
    }
  }
  return null;
}

const ICON_KEYS: ReadonlySet<string> = new Set<StepIconKey>(Object.values(STEP_ICON));

const isIconKey = (value: string): value is StepIconKey => ICON_KEYS.has(value);

function asIconKey(value: string | null): StepIconKey | null {
  return value && isIconKey(value) ? value : null;
}

const SAVED_OUTPUT_PREFIX = "arden:managed-output/";

function readsSavedOutput(call: CallWordsInput): boolean {
  if (call.name !== VIEWED_TOOL.file_read) return false;
  const path = call.args?.path;
  return typeof path === "string" && path.trim().startsWith(SAVED_OUTPUT_PREFIX);
}

const WEB_PAGE_ACTION = { open_page: "open_page", find_in_page: "find_in_page" } as const;
type WebPageAction = (typeof WEB_PAGE_ACTION)[keyof typeof WEB_PAGE_ACTION];

const WEB_PAGE_ACTIONS: ReadonlySet<string> = new Set<WebPageAction>(
  Object.values(WEB_PAGE_ACTION)
);

const isWebPageAction = (value: string): value is WebPageAction => WEB_PAGE_ACTIONS.has(value);

const WEB_PAGE_ACTION_WORDS: Record<WebPageAction, string> = {
  open_page: "Read a page",
  find_in_page: "Searched a page"
};

function webPageAction(call: CallWordsInput): string | undefined {
  if (call.name.toLowerCase() !== VIEWED_TOOL.web_search) return undefined;
  const type = call.args?.type;
  return typeof type === "string" && isWebPageAction(type)
    ? WEB_PAGE_ACTION_WORDS[type]
    : undefined;
}

function savedArtifactDetail(args: CallWordsInput["args"], max: number): string | null {
  for (const value of [args?.title, args?.filename]) {
    if (typeof value === "string" && value.trim() !== "") return clipLine(value, max);
  }
  const path = args?.path;
  if (typeof path !== "string" || path.trim() === "") return null;
  const text = path.trim();
  return clipLine(fileName(text) || text, max);
}
