import type { AppDestination, EntityChangedEvent, RecordToldEvent } from "@arden-hq/protocol";

export const ROOT_CONTENT_TYPE = {
  text: "text",
  list: "list",
  image: "image",
  table: "table",
  link: "link",
  code: "code",
  blockquote: "blockquote",
  break: "break",
  definition: "definition",
  delete: "delete",
  emphasis: "emphasis",
  footnoteDefinition: "footnoteDefinition",
  footnoteReference: "footnoteReference",
  heading: "heading",
  html: "html",
  imageReference: "imageReference",
  inlineCode: "inlineCode",
  linkReference: "linkReference",
  listItem: "listItem",
  paragraph: "paragraph",
  strong: "strong",
  tableCell: "tableCell",
  tableRow: "tableRow",
  thematicBreak: "thematicBreak",
  yaml: "yaml",
  mdxJsxFlowElement: "mdxJsxFlowElement",
  mdxJsxTextElement: "mdxJsxTextElement",
  inlineMath: "inlineMath",
  math: "math"
} as const;

export const PHRASING_CONTENT_TYPE = {
  text: "text",
  image: "image",
  link: "link",
  break: "break",
  delete: "delete",
  emphasis: "emphasis",
  footnoteReference: "footnoteReference",
  html: "html",
  imageReference: "imageReference",
  inlineCode: "inlineCode",
  linkReference: "linkReference",
  strong: "strong",
  mdxJsxTextElement: "mdxJsxTextElement",
  inlineMath: "inlineMath"
} as const;

export const ROOT_TYPE = {
  text: "text",
  list: "list",
  image: "image",
  table: "table",
  link: "link",
  code: "code",
  blockquote: "blockquote",
  break: "break",
  definition: "definition",
  delete: "delete",
  emphasis: "emphasis",
  footnoteDefinition: "footnoteDefinition",
  footnoteReference: "footnoteReference",
  heading: "heading",
  html: "html",
  imageReference: "imageReference",
  inlineCode: "inlineCode",
  linkReference: "linkReference",
  listItem: "listItem",
  paragraph: "paragraph",
  strong: "strong",
  tableCell: "tableCell",
  tableRow: "tableRow",
  thematicBreak: "thematicBreak",
  yaml: "yaml",
  mdxJsxFlowElement: "mdxJsxFlowElement",
  mdxJsxTextElement: "mdxJsxTextElement",
  inlineMath: "inlineMath",
  math: "math",
  root: "root"
} as const;

export const APP_DESTINATION_KIND = {
  task: "task",
  space: "space",
  session: "session",
  automation: "automation",
  memory: "memory",
  settings: "settings",
  home: "home"
} as const satisfies Record<string, AppDestination["kind"]>;

type DestinationOf<Kind extends AppDestination["kind"]> = Extract<AppDestination, { kind: Kind }>;

export type SessionDestinationTurn = DestinationOf<"session">["turn"];

export const SESSION_DESTINATION_TURN = {
  latest: "latest",
  turn: "turn"
} as const satisfies Record<string, SessionDestinationTurn["kind"]>;

export const SETTINGS_DESTINATION_TAB = {
  general: "general",
  tab: "tab"
} as const satisfies Record<string, DestinationOf<"settings">["tab"]["kind"]>;

export const AUTOMATION_DESTINATION = {
  list: "list",
  automation: "automation"
} as const satisfies Record<string, DestinationOf<"automation">["target"]["kind"]>;

export const MEMORY_DESTINATION = {
  index: "index",
  page: "page"
} as const satisfies Record<string, DestinationOf<"memory">["target"]["kind"]>;

export const LINK = {
  none: "none",
  chat: "chat",
  automation: "automation",
  task: "task"
} as const satisfies Record<
  string,
  | RecordToldEvent["chat"]["kind"]
  | RecordToldEvent["automation"]["kind"]
  | RecordToldEvent["task"]["kind"]
>;

export const ENTITY_TARGET = { many: "many", one: "one" } as const satisfies Record<
  string,
  EntityChangedEvent["target"]["kind"]
>;
