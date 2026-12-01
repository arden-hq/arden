import {
  BookOpen01,
  CalendarDays,
  CheckList,
  FileText,
  Globe,
  Link2,
  Mail,
  MessageSquare,
  type ArdenIcon
} from "@/components/icons";

export const SOURCE_PROVIDER = {
  memory: "memory",
  gmail: "gmail",
  arden: "arden",
  drive: "drive",
  googleDrive: "google_drive",
  file: "file",
  filesystem: "filesystem",
  web: "web",
  calendar: "calendar",
  slack: "slack",
  github: "github",
  unknown: "unknown"
} as const;

type SourceProvider = (typeof SOURCE_PROVIDER)[keyof typeof SOURCE_PROVIDER];

export const ARDEN_SOURCE_KIND = {
  run: "run",
  automation: "automation",
  task: "task",
  space: "space"
} as const;

type ArdenSourceKind = (typeof ARDEN_SOURCE_KIND)[keyof typeof ARDEN_SOURCE_KIND];

function sourceProviderOf(provider: string): SourceProvider | undefined {
  const lower = provider.toLowerCase();
  return Object.values(SOURCE_PROVIDER).find((known) => known === lower);
}

function ardenSourceKindOf(kind: string): ArdenSourceKind | undefined {
  return Object.values(ARDEN_SOURCE_KIND).find((known) => known === kind);
}

export function readKind(place: { readonly provider: string; readonly kind: string }): {
  label: string;
  Icon: ArdenIcon;
} {
  switch (sourceProviderOf(place.provider)) {
    case SOURCE_PROVIDER.memory:
      return { label: "Memory", Icon: BookOpen01 };
    case SOURCE_PROVIDER.gmail:
      return { label: "Email", Icon: Mail };
    case SOURCE_PROVIDER.arden:
      if (ardenSourceKindOf(place.kind) === ARDEN_SOURCE_KIND.automation)
        return { label: "Automation", Icon: CalendarDays };
      if (ardenSourceKindOf(place.kind) === ARDEN_SOURCE_KIND.run)
        return { label: "Run", Icon: MessageSquare };
      if (ardenSourceKindOf(place.kind) === ARDEN_SOURCE_KIND.task)
        return { label: "Task", Icon: CheckList };
      if (ardenSourceKindOf(place.kind) === ARDEN_SOURCE_KIND.space)
        return { label: "Space", Icon: MessageSquare };
      return { label: "Chats", Icon: MessageSquare };
    case SOURCE_PROVIDER.drive:
    case SOURCE_PROVIDER.googleDrive:
      return { label: "Docs", Icon: FileText };
    case SOURCE_PROVIDER.file:
    case SOURCE_PROVIDER.filesystem:
      return { label: "Files", Icon: FileText };
    case SOURCE_PROVIDER.web:
      return { label: "Web", Icon: Globe };
    case SOURCE_PROVIDER.calendar:
      return { label: "Calendar", Icon: CalendarDays };
    case SOURCE_PROVIDER.slack:
      return { label: "Slack", Icon: Link2 };
    case SOURCE_PROVIDER.github:
      return { label: "GitHub", Icon: Link2 };
    case SOURCE_PROVIDER.unknown:
      return { label: "Source", Icon: Link2 };
    case undefined:
      return { label: place.provider, Icon: Link2 };
  }
}
